import { crmOtpApiVersion, crmOtpSenderId } from "./crm-otp-template.ts";
import { PURCHASE_TEMPLATE, PurchaseError, invoiceMessageWarning, invoiceParameters, isUuid, purchasePhone, validatePurchase } from "./purchase-invoice-domain.js";

// The crm-api gateway verifies the JWT. Reuse the existing reminder worker's
// additional server-only dispatch token, allowing valid stored scheduler JWTs
// to continue working after the project's service key is refreshed.
export function invoiceDispatchAuthorized(request: Request, token: string) {
  return Boolean(token && request.headers.get("X-Reminder-Dispatch-Token") === token && /^Bearer \S+$/.test(request.headers.get("Authorization") || ""));
}

export function purchaseInvoiceMessage(snapshot: any, jobId: string) {
  return {
    messaging_product: "whatsapp", to: snapshot.phone.slice(1), type: "template", biz_opaque_callback_data: jobId,
    template: { name: PURCHASE_TEMPLATE, language: { code: "en" }, components: [
      { type: "body", parameters: invoiceParameters(snapshot).map((text: string) => ({ type: "text", text })) },
    ] },
  };
}

export function invoiceProviderError(value: any, token = "") {
  const safe = (text: any, max = 1200) => typeof text === "string" ? (token ? text.replaceAll(token, "[redacted]") : text).slice(0, max) : "";
  return { message: safe(value?.message) || "Meta rejected the invoice request.", details: safe(value?.error_data?.details),
    code: Number.isInteger(value?.code) ? value.code : null, subcode: Number.isInteger(value?.error_subcode) ? value.error_subcode : null, traceId: safe(value?.fbtrace_id, 200) };
}

async function purchaseRpc(deps: any, name: string, args: any = {}) {
  const { data, error } = await deps.client.rpc(name, args);
  if (error) {
    const code = String(error.code || "");
    if (code === "P0002") throw new PurchaseError(404, "Purchase not found.");
    if (code === "42501") throw new PurchaseError(403, "This purchase or store is not accessible.");
    if (code === "PT409") throw new PurchaseError(409, error.message || "This request conflicts with a saved purchase.");
    if (code === "PT429") throw new PurchaseError(429, error.message || "Wait before resending this invoice.");
    if (code.startsWith("22") || code === "P0001" || code === "23514") throw new PurchaseError(400, error.message || "Check the purchase details.");
    throw new PurchaseError(503, "Purchase storage is temporarily unavailable. Check history before retrying the same submission.");
  }
  return data;
}

export async function dispatchPurchaseInvoices(deps: any, jobId: string | null = null) {
  const jobs = await purchaseRpc(deps, "crm_claim_purchase_invoice_jobs", { p_limit: jobId ? 1 : 5, p_job: jobId });
  const counts: any = { processed: 0, accepted: 0, failed: 0, unknown: 0, pending: 0 };
  for (const job of jobs || []) {
    counts.processed++;
    const finish = async (status: string, messageId: string | null, error: any) => {
      const { data, error: saveError } = await deps.client.rpc("crm_finish_purchase_invoice_job", {
        p_job: job.id, p_claim: job.claim_token, p_status: status, p_message_id: messageId, p_error: error,
      });
      if (saveError || data !== true) return false;
      counts[status]++;
      return true;
    };
    // Claimed rows are durably reserved before any provider call. A crash here
    // expires to unknown; it never becomes an automatic resend.
    try {
      const { data: purchase, error: readError } = await deps.client.from("crm_purchases").select("snapshot,store_id,phone").eq("id", job.purchase_id).maybeSingle();
      if (readError || !purchase) { await finish("failed", null, { message: "The saved invoice could not be loaded." }); continue; }
      const { data: consent, error: consentError } = await deps.client.from("crm_whatsapp_consents").select("consented").eq("store_id", purchase.store_id).eq("phone", purchase.phone).maybeSingle();
      if (consentError || !consent?.consented) { await finish("failed", null, { message: "Customer consent is unavailable or has been withdrawn." }); continue; }
      const warning = invoiceMessageWarning(purchase.snapshot);
      if (warning) { await finish("failed", null, { message: warning }); continue; }
      const token = deps.getToken();
      if (!token) { await finish("failed", null, { message: "The CRM WhatsApp sender is unavailable. The purchase remains saved." }); continue; }
      let response: Response, result: any;
      try {
        response = await deps.fetch(`https://graph.facebook.com/${crmOtpApiVersion}/${crmOtpSenderId}/messages`, {
          method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify(purchaseInvoiceMessage(purchase.snapshot, job.id)), signal: AbortSignal.timeout(10000),
        });
        result = await response.json();
      } catch {
        await finish("unknown", null, { message: "Meta's response is unconfirmed. Check WhatsApp before a confirmed manual resend." });
        continue;
      }
      if (!response.ok || result?.error) {
        const error = invoiceProviderError(result?.error, token);
        const status = response.status >= 500 ? "unknown" : response.status === 429 && job.attempt_count < 3 ? "pending" : "failed";
        await finish(status, null, error);
        continue;
      }
      const messageId = result?.messages?.[0]?.id;
      if (typeof messageId !== "string" || !messageId || messageId.length > 512) { await finish("unknown", null, { message: "Meta returned no valid message ID. Delivery is unconfirmed; check WhatsApp before resending." }); continue; }
      if (!(await finish("accepted", messageId, null))) counts.unknown++;
    } catch {
      // Leave the durable claim intact if finalization itself is unavailable.
      // Its lease will become unknown, never an unsafe automatic retry.
      counts.unknown++;
    }
  }
  return counts;
}

export async function handlePurchases(ctx: any, request: Request, parts: string[], params: URLSearchParams, body: any, deps: any) {
  const actor = ctx.user.id, store = deps.requireStoreContext(ctx), method = request.method.toUpperCase();
  const common = { p_actor: actor, p_store: store };
  const decorate = (doc: any) => ({ ...doc, invoiceWarning: invoiceMessageWarning(doc) });
  const queue = (doc: any) => {
    if (doc.whatsapp?.status === "pending" && doc.whatsapp.jobId) {
      try { deps.defer(dispatchPurchaseInvoices(deps, doc.whatsapp.jobId).catch(() => {})); }
      catch { /* The committed outbox is picked up by the durable scheduler. */ }
    }
    return decorate(doc);
  };
  if (parts[1] === "status" && parts.length === 2 && method === "GET") {
    const { data, error } = await deps.client.rpc("crm_purchase_invoice_ready");
    return { status: 200, body: { ready: !error && data === true, whatsappConfigured: Boolean(deps.getToken()), backgroundConfigured: Boolean(deps.getDispatchToken()), deliveryTrackingConfigured: deps.webhookConfigured() } };
  }
  if (parts[1] === "consent" && parts.length === 2 && method === "POST") {
    const phone = purchasePhone(body?.phone);
    if (!phone) throw new PurchaseError(400, "Enter a valid Indian mobile number.");
    const { data, error } = await deps.client.from("crm_whatsapp_consents").select("consented,confirmed_at").eq("store_id", store).eq("phone", phone).maybeSingle();
    if (error) throw new PurchaseError(503, "Customer consent could not be checked.");
    return { status: 200, body: { consented: data?.consented === true, confirmedAt: data?.confirmed_at || null } };
  }
  if (parts.length === 1 && method === "GET") {
    const rawPage = params.get("page") || "1";
    if (!/^\d{1,6}$/.test(rawPage)) throw new PurchaseError(400, "Choose a valid history page.");
    return { status: 200, body: await purchaseRpc(deps, "crm_list_purchases", { ...common, p_page: Number(rawPage), p_query: (params.get("q") || "").trim() }) };
  }
  if (parts.length === 1 && method === "POST") {
    const values = validatePurchase(body);
    const hash = await deps.hash(`purchase:${JSON.stringify(values)}`);
    const doc = await purchaseRpc(deps, "crm_create_purchase", { ...common, p_id: values.requestId, p_hash: hash, p_values: values });
    return { status: doc.replayed ? 200 : 201, body: queue(doc) };
  }
  const id = parts[1] === "by-request" ? parts[2] : parts[1];
  if (!isUuid(id)) throw new PurchaseError(404, "Purchase not found.");
  if ((parts.length === 2 || parts.length === 3 && parts[1] === "by-request") && method === "GET") return { status: 200, body: decorate(await purchaseRpc(deps, "crm_get_purchase", { ...common, p_id: id })) };
  if (parts[2] === "resend" && parts.length === 3 && method === "POST") {
    if (!isUuid(body?.requestId) || body?.confirmed !== true) throw new PurchaseError(400, "Confirm before resending the saved invoice.");
    const current = await purchaseRpc(deps, "crm_get_purchase", { ...common, p_id: id });
    const warning = invoiceMessageWarning(current);
    if (warning) throw new PurchaseError(400, warning);
    return { status: 202, body: queue(await purchaseRpc(deps, "crm_resend_purchase_invoice", { ...common, p_purchase: id, p_request: body.requestId, p_confirmed: true, p_consent: body.consentConfirmed === true })) };
  }
  throw new PurchaseError(405, "Saved invoices are historical snapshots. This operation is not supported.");
}
