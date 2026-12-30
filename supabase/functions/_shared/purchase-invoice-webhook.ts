import { crmOtpSenderId } from "./crm-otp-template.ts";
import { isUuid } from "./purchase-invoice-domain.js";

export async function validMetaSignature(raw: string | Uint8Array, signature: string | null, secret: string) {
  if (!secret || !signature || !/^sha256=[0-9a-f]{64}$/i.test(signature)) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const digest = Uint8Array.from(signature.slice(7).match(/../g)!, byte => parseInt(byte, 16));
  return await crypto.subtle.verify("HMAC", key, digest, typeof raw === "string" ? new TextEncoder().encode(raw) : raw);
}

export async function handlePurchaseInvoiceWebhook(request: Request, deps: any) {
  const url = new URL(request.url);
  if (request.method === "GET") {
    const token = deps.getVerifyToken();
    const challenge = url.searchParams.get("hub.challenge") || "";
    if (!token || url.searchParams.get("hub.mode") !== "subscribe" || url.searchParams.get("hub.verify_token") !== token || !/^\d{1,200}$/.test(challenge)) return new Response(null, { status: 403 });
    return new Response(challenge, { headers: { "Content-Type": "text/plain" } });
  }
  if (request.method !== "POST") return new Response(null, { status: 405 });
  if (!deps.getAppSecret()) return Response.json({ error: "CRM delivery tracking is not configured." }, { status: 503 });
  if (Number(request.headers.get("content-length") || 0) > 524288) return new Response(null, { status: 413 });
  const reader = request.body?.getReader();
  if (!reader) return new Response(null, { status: 400 });
  const chunks: Uint8Array[] = []; let length = 0;
  try {
    while (true) { const { done, value } = await reader.read(); if (done) break; length += value.byteLength; if (length > 524288) { await reader.cancel(); return new Response(null, { status: 413 }); } chunks.push(value); }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  const raw = new TextDecoder().decode(bytes);
  if (!(await validMetaSignature(bytes, request.headers.get("X-Hub-Signature-256"), deps.getAppSecret()))) return new Response(null, { status: 401 });
  let body: any;
  try { body = JSON.parse(raw); } catch { return new Response(null, { status: 400 }); }
  let applied = 0, processed = 0;
  if (body?.object !== "whatsapp_business_account") return Response.json({ received: true, applied });
  for (const entry of Array.isArray(body.entry) ? body.entry : []) {
    if (String(entry.id) !== "932232156044724") continue;
    for (const change of Array.isArray(entry.changes) ? entry.changes : []) {
      if (change.field !== "messages" || String(change.value?.metadata?.phone_number_id) !== crmOtpSenderId) continue;
      for (const event of Array.isArray(change.value?.statuses) ? change.value.statuses : []) {
        if (++processed > 200) return new Response(null, { status: 413 });
        if (!["sent", "delivered", "read", "failed"].includes(event.status) || typeof event.id !== "string" || event.id.length > 512 || !/^\d{1,12}$/.test(String(event.timestamp)) || !/^91[6-9]\d{9}$/.test(String(event.recipient_id))) continue;
        const at = new Date(Number(event.timestamp) * 1000);
        if (!Number.isFinite(at.getTime()) || at.getTime() > Date.now() + 86400000) continue;
        const provider = event.errors?.[0];
        const safe = (value: any) => typeof value === "string" ? value.slice(0, 1200).replaceAll(deps.getToken() || "\u0000", "[redacted]") : "";
        const error = provider ? { message: safe(provider.message || provider.title) || "Meta reported failed delivery.", code: Number.isInteger(provider.code) ? provider.code : null, details: safe(provider.error_data?.details) } : null;
        const { data, error: dbError } = await deps.client.rpc("crm_apply_purchase_invoice_status", {
          p_message: event.id, p_job: isUuid(event.biz_opaque_callback_data) ? event.biz_opaque_callback_data : null,
          p_recipient: String(event.recipient_id), p_status: event.status, p_at: at.toISOString(), p_error: error,
        });
        if (dbError) return Response.json({ error: "Delivery status storage is temporarily unavailable." }, { status: 503 });
        if (data === true) applied++;
      }
    }
  }
  return Response.json({ received: true, applied });
}
