import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import { purchasesApi } from "../services/api.js";
import { invoiceDateText, money, quantityText, WHATSAPP_LABELS } from "../utils/purchaseInvoice.js";
import PurchaseInvoicePreview, { PurchaseWhatsAppStatus } from "../components/PurchaseInvoicePreview.jsx";
import ConfirmationDialog from "../components/ConfirmationDialog.jsx";
import { LoadingPanel, RequestError } from "../components/RequestState.jsx";
import "../styles/purchases.css";

export default function PurchaseDetail() {
  const { id } = useParams();
  const location = useLocation();
  const [purchase, setPurchase] = useState(null), [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false), [resendConsent, setResendConsent] = useState(false);
  const [sending, setSending] = useState(false), [resendError, setResendError] = useState(""), [notice, setNotice] = useState("");
  const loadBusy = useRef(false), resendBusy = useRef(false), resendId = useRef("");
  const loadVersion = useRef(0);
  const load = useCallback(async () => {
    const version = ++loadVersion.current;
    loadBusy.current = true;
    try { const { data } = await purchasesApi.get(id); if (version === loadVersion.current) { setPurchase(data); setError(""); } }
    catch (requestError) { if (version === loadVersion.current) setError(requestError.response?.data?.detail || "The invoice could not be loaded."); }
    finally { if (version === loadVersion.current) loadBusy.current = false; }
  }, [id]);
  useEffect(() => { setPurchase(null); void load(); return () => { loadVersion.current++; }; }, [load]);
  useEffect(() => {
    const refresh = () => { if (!document.hidden && !loadBusy.current) void load(); };
    const timer = window.setInterval(refresh, 5000);
    window.addEventListener("focus", refresh);
    return () => { clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [load]);
  function confirmResend() {
    try { resendId.current = sessionStorage.getItem(`crm-invoice-resend:${id}`) || crypto.randomUUID(); }
    catch { resendId.current ||= crypto.randomUUID(); }
    setResendError(""); setConfirm(true);
  }
  async function resend() {
    if (resendBusy.current) return;
    resendBusy.current = true; setSending(true); setResendError("");
    try { sessionStorage.setItem(`crm-invoice-resend:${id}`, resendId.current); } catch { /* the server also prevents duplicate active jobs */ }
    try {
      const { data } = await purchasesApi.resend(id, { requestId: resendId.current, confirmed: true, consentConfirmed: resendConsent });
      loadVersion.current++; loadBusy.current = false;
      setPurchase(data); setConfirm(false); setNotice("The saved invoice was queued for WhatsApp. Its delivery result will appear below.");
      try { sessionStorage.removeItem(`crm-invoice-resend:${id}`); } catch { /* no effect on the saved queue entry */ }
    } catch (requestError) { setResendError(requestError.response?.data?.detail || "The resend outcome is unconfirmed. Check the delivery attempts before trying again."); }
    finally { resendBusy.current = false; setSending(false); }
  }
  if (!purchase && !error) return <LoadingPanel label="Loading invoice" />;
  if (!purchase) return <RequestError message={error} onRetry={load} />;
  const whatsapp = purchase.whatsapp || { status: "not_sent" };
  const unconfirmed = ["accepted", "pending", "processing", "unknown", "sent"].includes(whatsapp.status);
  return <div className="purchases-workspace">
    <nav aria-label="breadcrumb" className="mb-3 purchase-no-print"><ol className="breadcrumb mb-0"><li className="breadcrumb-item"><Link to="/purchases">Purchases</Link></li><li className="breadcrumb-item active">{purchase.invoiceNumber}</li></ol></nav>
    <div className="page-header d-flex flex-wrap justify-content-between align-items-start gap-3 mb-4"><div><div className="eyebrow">Vestano Finance · Invoice</div><h1 className="h2 mb-2">{purchase.invoiceNumber}</h1><p className="text-secondary mb-0">Invoice Date: {invoiceDateText(purchase.invoiceDate)}</p></div><Link className="btn btn-primary purchase-no-print" to="/purchases/new">New purchase</Link></div>
    {location.state?.purchaseSaved && <div className="alert alert-success purchase-no-print" role="status">Purchase saved successfully. All product lines and payment details have been recorded.{whatsapp.status !== "not_sent" ? " The WhatsApp invoice was queued automatically." : " No WhatsApp invoice was requested."}</div>}
    {notice && <div className="alert alert-success purchase-no-print" role="status">{notice}</div>}{error && <div className="alert alert-warning" role="alert">{error}</div>}
    <div className="row g-4 align-items-start"><div className="col-12 col-xl-7">
      <section className="panel mb-4" aria-label="Saved invoice"><h2 className="h5 mb-1">{purchase.customerName}</h2><p className="text-secondary mb-4">{purchase.phone}</p>
        <div className="table-responsive"><table className="table purchase-invoice-table"><thead><tr><th>No.</th><th>Product Name</th><th>Quantity</th><th>Unit Price</th><th>Total Amount</th></tr></thead><tbody>{purchase.items.map((item, index) => <tr key={index}><td>{index + 1}</td><td>{item.name}</td><td>{quantityText(item.quantity)}</td><td>₹{money(item.unitPricePaise, true)}</td><td>₹{money(item.totalPaise, true)}</td></tr>)}</tbody></table></div>
        <dl className="purchase-totals mt-3">{[["Total Amount", purchase.totalPaise], ["Discount", purchase.discountPaise], ["Net Amount", purchase.netPaise], ["Amount Paid", purchase.paidPaise], ["Balance Due", purchase.balancePaise]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>₹{money(value, true)}</dd></div>)}<div><dt>Payment Mode</dt><dd>{purchase.paymentMode}</dd></div><div><dt>Payment Status</dt><dd>{purchase.paymentStatus}</dd></div></dl>
        <p className="text-secondary small mt-3 mb-0">This invoice preserves the product and customer details recorded at purchase time.</p>
      </section>
      <section className="panel purchase-no-print" id="resend-invoice" aria-labelledby="purchase-delivery-heading"><div className="d-flex flex-wrap justify-content-between gap-2 mb-3"><h2 className="h5 mb-0" id="purchase-delivery-heading">WhatsApp delivery</h2><PurchaseWhatsAppStatus delivery={whatsapp} /></div>
        {unconfirmed && <p className="text-secondary">{whatsapp.status === "unknown" ? "The request outcome is unconfirmed. Check WhatsApp before resending; an earlier copy may already exist." : "Acceptance or sending does not confirm delivery. Delivered and Read appear only after verified Meta status events."}</p>}
        {whatsapp.messageId && <p className="small purchase-delivery-id">WhatsApp message ID: {whatsapp.messageId}</p>}
        {whatsapp.error && <div className="alert alert-warning" role="alert"><div>{whatsapp.error.message}</div>{whatsapp.error.details && <div className="small mt-1">{whatsapp.error.details}</div>}{whatsapp.error.code != null && <div className="small mt-1">Meta error code: {whatsapp.error.code}</div>}</div>}
        {purchase.invoiceWarning && <div className="alert alert-warning" role="status">{purchase.invoiceWarning}</div>}
        {!purchase.currentConsent && <div className="form-check mb-3"><input id="purchase-resend-consent" className="form-check-input" type="checkbox" checked={resendConsent} onChange={event => setResendConsent(event.target.checked)} /><label className="form-check-label" htmlFor="purchase-resend-consent">Customer has now consented to WhatsApp invoices</label></div>}
        <button className="btn btn-outline-primary" type="button" onClick={confirmResend} disabled={sending || ["pending", "processing"].includes(whatsapp.status) || Boolean(purchase.invoiceWarning) || !purchase.currentConsent && !resendConsent}>Resend WhatsApp Invoice</button>
        <details className="mt-4"><summary>Delivery attempts ({purchase.deliveryAttempts?.length || 0})</summary><ol className="small mt-2 mb-0">{(purchase.deliveryAttempts || []).map(attempt => <li className="mb-2 purchase-delivery-id" key={attempt.id}>{WHATSAPP_LABELS[attempt.status] || attempt.status}{attempt.status === "unknown" ? " · Unconfirmed" : ""}{attempt.messageId ? ` · ${attempt.messageId}` : ""}{attempt.error?.message ? ` · ${attempt.error.message}` : ""}</li>)}</ol></details>
      </section>
    </div><div className="col-12 col-xl-5"><PurchaseInvoicePreview purchase={purchase} /></div></div>
    <ConfirmationDialog open={confirm} title="Resend WhatsApp invoice?" description="Send the original saved invoice again. The customer may already have received an earlier copy." details={<><strong>{purchase.invoiceNumber}</strong><div>{purchase.customerName} · {purchase.phone}</div><div className="small mt-2">Current status: {WHATSAPP_LABELS[whatsapp.status] || whatsapp.status}. A new request is protected against double-clicks and retries.</div></>} actionLabel="Confirm resend" onConfirm={resend} onCancel={() => { if (!sending) setConfirm(false); }} busy={sending} error={resendError} />
  </div>;
}
