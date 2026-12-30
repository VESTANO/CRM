// Shared by the browser preview and backend. All arithmetic uses integer paise.
export const PURCHASE_TEMPLATE = "vestano_purchase_invoice";
export const MAX_INVOICE_MESSAGE = 32768;
export const MAX_PURCHASE_PAISE = 99999999999;
export const PAYMENT_MODES = ["Cash", "UPI", "Bank Transfer", "Card", "Credit", "Other"];
export const WHATSAPP_LABELS = { not_sent: "Not Sent", pending: "Pending", processing: "Pending", unknown: "Pending", accepted: "Accepted", sent: "Sent", delivered: "Delivered", read: "Read", failed: "Failed" };

export class PurchaseError extends Error {
  constructor(status, message, errors = {}) { super(message); this.status = status; this.errors = errors; }
}
const invalid = (field, message) => { throw new PurchaseError(400, message, { [field]: [message] }); };
export const singleLine = value => typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
export const isUuid = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export function purchasePhone(value) {
  let digits = typeof value === "string" ? value.trim().replace(/[\s()-]/g, "") : "";
  if (digits.startsWith("+")) digits = digits.slice(1);
  else if (digits.startsWith("00")) digits = digits.slice(2);
  if (/^0[6-9]\d{9}$/.test(digits)) digits = digits.slice(1);
  if (/^[6-9]\d{9}$/.test(digits)) digits = `91${digits}`;
  return /^91[6-9]\d{9}$/.test(digits) ? `+${digits}` : "";
}

export function decimalUnits(value, places, field = "amount", maximum = BigInt(MAX_PURCHASE_PAISE)) {
  let text = typeof value === "number" || typeof value === "string" ? String(value).trim() : "";
  if (text.startsWith(".")) text = `0${text}`;
  if (!new RegExp(`^(?:0|[1-9]\\d{0,9})(?:\\.\\d{1,${places}})?$`).test(text)) invalid(field, `Enter a non-negative value with at most ${places} decimal places.`);
  const [whole, fraction = ""] = text.split(".");
  const units = BigInt(whole) * 10n ** BigInt(places) + BigInt(fraction.padEnd(places, "0"));
  if (units > maximum) invalid(field, "This value exceeds the supported invoice amount.");
  return units;
}
export const paise = (value, field = "amount") => Number(decimalUnits(value, 2, field));
export function money(paiseValue, fixed = false) {
  const value = BigInt(paiseValue || 0);
  const whole = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(value / 100n);
  const fraction = String(value % 100n).padStart(2, "0");
  return `${whole}${fixed || fraction !== "00" ? `.${fraction}` : ""}`;
}
export function quantityText(value) { return String(value).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, ""); }
export function validInvoiceDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000-")) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
export const invoiceDateText = value => validInvoiceDate(value) ? value.split("-").reverse().join("/") : "DD/MM/YYYY";

export function purchaseTotals(items, discount = "0", paid = "0") {
  if (!Array.isArray(items) || items.length < 1 || items.length > 200) invalid("items", "Enter between one and 200 manual product rows.");
  let total = 0n;
  const lines = items.map((item, index) => {
    const name = singleLine(item?.name);
    if (!name || name.length > 200 || /[\u0000-\u001f\u007f]/.test(name)) invalid(`items.${index}.name`, "Enter a product name of up to 200 characters.");
    const units = decimalUnits(item.quantity, 3, `items.${index}.quantity`, 1000000000n);
    if (units <= 0n) invalid(`items.${index}.quantity`, "Quantity must be greater than zero.");
    const unitPricePaise = decimalUnits(item.unitPrice, 2, `items.${index}.unitPrice`);
    const linePaise = (units * unitPricePaise + 500n) / 1000n;
    total += linePaise;
    if (total > BigInt(MAX_PURCHASE_PAISE)) invalid("items", "The invoice total exceeds the supported amount.");
    return { name, quantity: `${units / 1000n}.${String(units % 1000n).padStart(3, "0")}`, unitPricePaise: Number(unitPricePaise), totalPaise: Number(linePaise), position: index + 1 };
  });
  const discountPaise = decimalUnits(discount, 2, "discount");
  const paidPaise = decimalUnits(paid, 2, "paid");
  if (discountPaise > total) invalid("discount", "Discount cannot exceed the total amount.");
  const net = total - discountPaise;
  if (paidPaise > net) invalid("paid", "Amount paid cannot exceed the net amount.");
  return { items: lines, totalPaise: Number(total), discountPaise: Number(discountPaise), netPaise: Number(net), paidPaise: Number(paidPaise), balancePaise: Number(net - paidPaise), paymentStatus: paidPaise === net ? "Paid" : paidPaise === 0n ? "Unpaid" : "Partially Paid" };
}

export function validatePurchase(body) {
  const customerName = singleLine(body?.customerName);
  if (!customerName || customerName.length > 120 || /[\u0000-\u001f\u007f]/.test(customerName)) invalid("customerName", "Enter a customer name of up to 120 characters.");
  const phone = purchasePhone(body?.phone);
  if (!phone) invalid("phone", "Enter a valid Indian mobile number, with 10 digits or country code +91.");
  if (!isUuid(body?.requestId)) invalid("requestId", "The submission ID is invalid. Reload the purchase form.");
  if (!validInvoiceDate(body.invoiceDate)) invalid("invoiceDate", "Choose a valid invoice date.");
  if (!PAYMENT_MODES.includes(body.paymentMode)) invalid("paymentMode", "Choose a payment mode.");
  if (typeof body.consentConfirmed !== "boolean" || typeof body.sendWhatsapp !== "boolean") invalid("consentConfirmed", "Confirm the customer's WhatsApp preference.");
  if (body.sendWhatsapp && !body.consentConfirmed) invalid("consentConfirmed", "Record customer consent before sending a WhatsApp invoice.");
  const optionalId = (value, field) => {
    if (value == null || value === "") return null;
    if (!/^\d{1,15}$/.test(String(value)) || Number(value) <= 0) invalid(field, "Choose an accessible customer record.");
    return Number(value);
  };
  const customerId = optionalId(body.customerId, "customerId"), manualClientId = optionalId(body.manualClientId, "manualClientId");
  if (customerId && manualClientId) invalid("customerId", "Link only one customer record.");
  return { requestId: body.requestId, customerName, phone, invoiceDate: body.invoiceDate, paymentMode: body.paymentMode, consentConfirmed: body.consentConfirmed, sendWhatsapp: body.sendWhatsapp, customerId, manualClientId, ...purchaseTotals(body.items, body.discount ?? "0", body.paid ?? "0") };
}

export function invoiceParameters(purchase) {
  const items = purchase.items || [];
  const summary = items.map((item, index) => `${index + 1}. ${singleLine(item.name)} × ${quantityText(item.quantity)} @ ₹${money(item.unitPricePaise)} = ₹${money(item.totalPaise)}`).join(" | ");
  return [singleLine(purchase.customerName), purchase.invoiceNumber || "Assigned on submission", invoiceDateText(purchase.invoiceDate), summary,
    money(purchase.totalPaise), money(purchase.discountPaise), money(purchase.netPaise), money(purchase.paidPaise), money(purchase.balancePaise), purchase.paymentMode || "Cash"];
}
export function renderPurchaseInvoice(purchase) {
  const p = invoiceParameters(purchase);
  return `Dear ${p[0] || "Customer name"},\n\nThank you for your purchase.\n\nInvoice No: ${p[1]}\nInvoice Date: ${p[2]}\n\n🛍️ Purchased Items\n${p[3] || "Product details"}\n\n━━━━━━━━━━━━━━━━\nTotal Amount: ₹${p[4]}\nDiscount: ₹${p[5]}\nNet Amount: ₹${p[6]}\nAmount Paid: ₹${p[7]}\nBalance Due: ₹${p[8]}\n━━━━━━━━━━━━━━━━\n\nPayment Mode: ${p[9]}\n\nThank you for shopping with us.`;
}
export function invoiceMessageWarning(purchase) {
  const parameters = invoiceParameters(purchase);
  if (parameters.some(value => /[\r\n\t\u0000]/.test(value))) return "A template value contains unsupported control characters. The full purchase is saved, but its invoice cannot be sent.";
  // This approved template is body-only. Never truncate its item parameter.
  if (renderPurchaseInvoice(purchase).length > MAX_INVOICE_MESSAGE || parameters.reduce((sum, value) => sum + value.length, 0) > MAX_INVOICE_MESSAGE) return "The complete invoice exceeds the supported WhatsApp message length. The purchase and every line item are preserved; no incomplete invoice will be sent.";
  return "";
}
