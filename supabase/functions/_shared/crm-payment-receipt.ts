import { crmOtpApiVersion, crmOtpSenderId } from "./crm-otp-template.ts";

export const paymentReceiptTemplate = "vestano_payment_receipt";
export class PaymentReceiptError extends Error {
  status: number;
  payload: Record<string, any>;
  constructor(status: number, message: string, payload: Record<string, any> = {}) {
    super(message);
    this.status = status;
    this.payload = payload;
  }
}

export function normalizeReceiptPhone(value: unknown) {
  if (typeof value !== "string") return "";
  let digits = value.trim().replace(/[\s()-]/g, "");
  if (digits.startsWith("+")) digits = digits.slice(1);
  else if (digits.startsWith("00")) digits = digits.slice(2);
  if (/^0[6-9]\d{9}$/.test(digits)) digits = digits.slice(1);
  if (/^[6-9]\d{9}$/.test(digits)) digits = `91${digits}`;
  return /^91[6-9]\d{9}$/.test(digits) ? `+${digits}` : "";
}

export function validatePaymentReceipt(body: any) {
  const errors: Record<string, string[]> = {};
  const customerName = typeof body?.customerName === "string" ? body.customerName.replace(/\s+/g, " ").trim() : "";
  const phone = normalizeReceiptPhone(body?.phone);
  const rawAmount = ["string", "number"].includes(typeof body?.amount) ? String(body.amount).trim() : "";
  const amount = Number(rawAmount);
  const receiptNumber = typeof body?.receiptNumber === "string" ? body.receiptNumber.trim() : "";
  const paymentDate = typeof body?.paymentDate === "string" ? body.paymentDate : "";
  const requestId = typeof body?.requestId === "string" ? body.requestId : "";
  if (!customerName || customerName.length > 120 || /[\u0000-\u001f\u007f]/.test(customerName)) errors.customerName = ["Enter a customer name of up to 120 characters."];
  if (!phone) errors.phone = ["Enter a valid Indian mobile number, with 10 digits or country code +91."];
  if (!/^(?:0|[1-9]\d{0,8})(?:\.\d{1,2})?$/.test(rawAmount) || !Number.isFinite(amount) || amount <= 0) errors.amount = ["Enter an amount above zero, up to 99,99,99,999.99, with at most two decimal places."];
  if (!/^[A-Za-z0-9][A-Za-z0-9/_ .-]{0,79}$/.test(receiptNumber)) errors.receiptNumber = ["Enter a receipt number of up to 80 letters, numbers, spaces, /, _, . or -."];
  const date = /^\d{4}-\d{2}-\d{2}$/.test(paymentDate) && !paymentDate.startsWith("0000-") ? new Date(`${paymentDate}T00:00:00Z`) : null;
  if (!date || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== paymentDate) errors.paymentDate = ["Choose a valid payment date."];
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) errors.requestId = ["Refresh the form before sending this receipt."];
  if (Object.keys(errors).length) throw new PaymentReceiptError(400, "Check the receipt details.", { errors });
  return {
    customerName, phone, amount: amount.toFixed(2), receiptNumber, paymentDate, requestId,
    formattedAmount: new Intl.NumberFormat("en-IN", { minimumFractionDigits: amount % 1 ? 2 : 0, maximumFractionDigits: 2 }).format(amount),
    formattedDate: paymentDate.split("-").reverse().join("/"),
  };
}

export function paymentReceiptMessage(receipt: ReturnType<typeof validatePaymentReceipt>) {
  return {
    messaging_product: "whatsapp", to: receipt.phone.slice(1), type: "template",
    template: { name: paymentReceiptTemplate, language: { code: "en" }, components: [
      { type: "body", parameters: [receipt.customerName, receipt.formattedAmount, receipt.receiptNumber, receipt.formattedDate].map(text => ({ type: "text", text })) },
    ] },
  };
}

// Return the provider's useful diagnostics, never its headers or our token.
function providerError(value: any, token: string) {
  const safe = (text: unknown, max = 1000) => typeof text === "string" ? text.replaceAll(token, "[redacted]").slice(0, max) : "";
  return {
    message: safe(value?.message) || "Meta rejected the payment receipt request.",
    code: Number.isInteger(value?.code) ? value.code : null,
    subcode: Number.isInteger(value?.error_subcode) ? value.error_subcode : null,
    details: safe(value?.error_data?.details), type: safe(value?.type, 100), traceId: safe(value?.fbtrace_id, 200),
  };
}

function acceptedResult(entry: any, duplicate = false, logSaved = true) {
  return {
    status: "accepted", deliveryStatus: "unconfirmed", messageId: entry.meta_message_id,
    requestId: entry.id, receiptNumber: entry.receipt_number, duplicate, logSaved,
    detail: duplicate ? "Meta already accepted this receipt. No duplicate message was sent." : "Meta accepted the receipt request. Delivery is not yet confirmed; check the recipient's WhatsApp.",
  };
}

// Dependencies are supplied by the CRM function. Tests supply a fake provider;
// neither this module nor its tests read credentials or send on import.
export async function sendPaymentReceiptTest(ctx: any, body: any, deps: any) {
  deps.requireAdmin(ctx);
  const storeId = deps.requireStoreContext(ctx);
  const receipt = validatePaymentReceipt(body);
  const token = deps.getToken();
  if (!token) throw new PaymentReceiptError(503, "The existing CRM WhatsApp sender is unavailable. Contact your CRM administrator.");
  const phoneHash = await deps.hash(`receipt-phone:${receipt.phone}`);
  const payloadHash = await deps.hash(JSON.stringify([receipt.customerName, receipt.phone, receipt.amount, receipt.receiptNumber, receipt.paymentDate]));
  const { data: claim, error: claimError } = await deps.client.rpc("crm_claim_payment_receipt_test", {
    p_id: receipt.requestId, p_actor: ctx.user.id, p_store: storeId, p_phone_hash: phoneHash, p_payload_hash: payloadHash,
    p_recipient_mask: `+91••••••${receipt.phone.slice(-4)}`, p_receipt_number: receipt.receiptNumber,
    p_amount: receipt.amount, p_payment_date: receipt.paymentDate,
  });
  deps.checkDb(claimError);
  if (!claim || claim.outcome === "conflict") throw new PaymentReceiptError(409, "This request ID was already used for different receipt details. Reset the form before continuing.");
  if (claim.outcome === "receipt_conflict") throw new PaymentReceiptError(409, "A different test receipt already uses this receipt number and recipient. Use a new receipt number for a new test.");
  const entry = claim.entry;
  if (claim.outcome !== "claimed") {
    if (entry?.status === "accepted") return acceptedResult(entry, true);
    if (entry?.status === "rejected") throw new PaymentReceiptError(502, entry.error_details?.message || "Meta rejected this request.", { metaError: entry.error_details, status: "rejected", requestId: entry.id });
    throw new PaymentReceiptError(409, "A request for this receipt is already processing or its outcome is unconfirmed. Check WhatsApp before attempting another receipt number.", { status: entry?.status || "unknown", requestId: entry?.id });
  }

  const finish = async (status: string, messageId: string | null, error: any) => {
    try {
      const result = await deps.client.rpc("crm_finish_payment_receipt_test", {
        p_id: receipt.requestId, p_actor: ctx.user.id, p_store: storeId,
        p_status: status, p_message_id: messageId, p_error: error,
      });
      return !result.error && result.data === true;
    } catch { return false; }
  };
  let response: Response;
  let result: any;
  try {
    response = await deps.fetch(`https://graph.facebook.com/${crmOtpApiVersion}/${crmOtpSenderId}/messages`, {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(paymentReceiptMessage(receipt)), signal: AbortSignal.timeout(10_000),
    });
    result = await response.json();
  } catch {
    const message = "Meta's response could not be confirmed. The receipt may have been accepted. Check WhatsApp before trying another receipt number; this request will not be resent automatically.";
    await finish("unknown", null, { message });
    throw new PaymentReceiptError(502, message, { status: "unknown", requestId: receipt.requestId });
  }
  if (!response.ok || result?.error) {
    const error = providerError(result?.error, token);
    // A server-side error can arrive after processing. Keep it reserved.
    const status = response.status >= 500 ? "unknown" : "rejected";
    await finish(status, null, error);
    throw new PaymentReceiptError(502, error.message, { metaError: error, status, requestId: receipt.requestId });
  }
  const messageId = result?.messages?.[0]?.id;
  if (typeof messageId !== "string" || !messageId || messageId.length > 512) {
    const message = "Meta returned no valid message ID. Delivery is unconfirmed. Check WhatsApp before attempting another receipt number.";
    await finish("unknown", null, { message });
    throw new PaymentReceiptError(502, message, { status: "unknown", requestId: receipt.requestId });
  }
  const logSaved = await finish("accepted", messageId, null);
  return acceptedResult({ id: receipt.requestId, meta_message_id: messageId, receipt_number: receipt.receiptNumber }, false, logSaved);
}
