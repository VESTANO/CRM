import { invoiceMessageWarning, renderPurchaseInvoice, WHATSAPP_LABELS } from "../utils/purchaseInvoice.js";

export function PurchaseWhatsAppStatus({ delivery = { status: "not_sent" } }) {
  const status = delivery.status || "not_sent";
  const tone = ["delivered", "read"].includes(status) ? "success" : status === "failed" ? "danger" : ["pending", "processing", "unknown"].includes(status) ? "warning" : "secondary";
  return <span className={`badge text-bg-${tone}`}>{WHATSAPP_LABELS[status] || "Not Sent"}{status === "unknown" ? " · Unconfirmed" : ""}</span>;
}

export default function PurchaseInvoicePreview({ purchase, error = "" }) {
  const warning = purchase ? invoiceMessageWarning(purchase) : "";
  return <section className="panel purchase-preview" aria-labelledby="purchase-preview-heading">
    <div className="d-flex flex-wrap justify-content-between gap-2 mb-3"><h2 className="h5 mb-0" id="purchase-preview-heading">WhatsApp invoice preview</h2><span className="badge text-bg-light">UTILITY · en</span></div>
    {error ? <p className="text-secondary" role="status">{error}</p> : <div className="purchase-preview-message" aria-live="polite" aria-atomic="true">{renderPurchaseInvoice(purchase || {})}</div>}
    {warning && <div className="alert alert-warning mt-3 mb-0" role="status">{warning}</div>}
    <p className="text-secondary small mt-3 mb-0">Vestano Finance · +919249536159. Delivery is confirmed only by Meta's delivery events.</p>
  </section>;
}
