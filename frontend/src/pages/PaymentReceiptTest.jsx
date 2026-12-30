import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import WhatsAppTestTabs from "../components/WhatsAppTestTabs.jsx";
import { paymentReceiptTestApi } from "../services/api.js";
import { indiaDateInput } from "../utils/indiaTime.js";
import { receiptPhone, receiptPreview } from "../utils/paymentReceipt.js";
import "../styles/payment-receipt-test.css";

const emptyForm = () => ({ customerName: "", phone: "", amount: "", receiptNumber: "", paymentDate: indiaDateInput() });

export default function PaymentReceiptTest() {
  const [form, setForm] = useState(emptyForm);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [ready, setReady] = useState(false);
  const [setupMessage, setSetupMessage] = useState("Checking receipt sender…");
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState({});
  const [metaError, setMetaError] = useState(null);
  const [uncertain, setUncertain] = useState(false);

  useEffect(() => {
    let active = true;
    paymentReceiptTestApi.status().then(({ data }) => {
      if (!active) return;
      setReady(data.ready === true);
      setSetupMessage(data.ready ? "" : "Payment receipt testing is not available on the current backend yet. It uses your existing CRM WhatsApp sender.");
    }).catch((requestError) => {
      if (!active) return;
      setReady(false);
      setSetupMessage(requestError.response?.data?.detail === "Open a store before accessing its business data."
        ? "Open a store from Stores & access before testing a payment receipt."
        : "Payment receipt testing is awaiting the backend update or connection. OTP Check remains available.");
    });
    return () => { active = false; };
  }, []);

  function change(field, value) {
    if (sendingRef.current) return;
    setForm(current => ({ ...current, [field]: value }));
    setRequestId(crypto.randomUUID());
    setFieldErrors({}); setError(""); setMetaError(null); setResult(null); setUncertain(false);
  }

  function reset() {
    if (sendingRef.current) return;
    setForm(emptyForm()); setRequestId(crypto.randomUUID());
    setFieldErrors({}); setError(""); setMetaError(null); setResult(null); setUncertain(false);
  }

  async function send(event) {
    event.preventDefault();
    if (sendingRef.current || !ready || result || uncertain) return;
    const phone = receiptPhone(form.phone);
    if (!phone) { setFieldErrors({ phone: ["Enter a valid 10-digit Indian mobile number or use +91."] }); return; }
    sendingRef.current = true;
    setSending(true); setError(""); setFieldErrors({}); setMetaError(null);
    try {
      const { data } = await paymentReceiptTestApi.send({ ...form, phone, requestId });
      setResult(data);
    } catch (requestError) {
      const data = requestError.response?.data;
      const transportUncertain = !requestError.response || [0, 408, 504].includes(requestError.response.status);
      setError(transportUncertain ? "The request outcome could not be confirmed. Check WhatsApp before trying again." : data?.detail || "The receipt request failed. Please check the details.");
      setFieldErrors(data?.errors || {});
      setMetaError(data?.metaError || null);
      setUncertain(transportUncertain || ["unknown", "pending"].includes(data?.status));
      // Only a definite provider rejection is safe to retry as a new request.
      if (data?.status === "rejected") setRequestId(crypto.randomUUID());
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  const invalid = field => fieldErrors[field] ? " is-invalid" : "";
  const feedback = field => fieldErrors[field] && <div className="invalid-feedback" id={`receipt-${field}-error`}>{fieldErrors[field].join(" ")}</div>;

  return <div className="payment-receipt-test">
    <nav aria-label="breadcrumb" className="mb-3"><ol className="breadcrumb mb-0"><li className="breadcrumb-item"><Link to="/dashboard">Dashboard</Link></li><li className="breadcrumb-item active" aria-current="page">Payment Receipt Test</li></ol></nav>
    <div className="page-header mb-4"><div><div className="eyebrow">Meta WhatsApp</div><h1 className="h2 mb-2">Payment Receipt Test</h1><p className="text-secondary mb-0">Preview and send the approved Vestano Finance receipt to a consenting test recipient.</p></div></div>
    <WhatsAppTestTabs />
    <div className="row g-4 align-items-start">
      <div className="col-12 col-xl-6">
        <section className="panel" aria-labelledby="receipt-details-heading">
          <h2 className="h5 mb-2" id="receipt-details-heading">Receipt details</h2>
          <p className="text-secondary small mb-4">Manual messaging test only. Sending does not create a payment, invoice or accounting entry.</p>
          {setupMessage && <div className="alert alert-warning" role="status">{setupMessage}</div>}
          <form onSubmit={send} aria-busy={sending}>
            <fieldset disabled={sending}>
              <div className="mb-3"><label className="form-label" htmlFor="receipt-customerName">Customer Name</label><input className={`form-control${invalid("customerName")}`} id="receipt-customerName" value={form.customerName} onChange={event => change("customerName", event.target.value)} maxLength={120} autoComplete="name" required aria-invalid={Boolean(fieldErrors.customerName)} aria-describedby={fieldErrors.customerName ? "receipt-customerName-error" : undefined} />{feedback("customerName")}</div>
              <div className="mb-3"><label className="form-label" htmlFor="receipt-phone">Customer WhatsApp Number</label><input className={`form-control${invalid("phone")}`} id="receipt-phone" type="tel" inputMode="tel" value={form.phone} onChange={event => change("phone", event.target.value)} maxLength={24} placeholder="9876543210" autoComplete="tel" required aria-invalid={Boolean(fieldErrors.phone)} aria-describedby="receipt-phone-help receipt-phone-error" /><div className="form-text" id="receipt-phone-help">Enter an Indian mobile number; +91 is added automatically. {receiptPhone(form.phone) && <span>To: {receiptPhone(form.phone)}</span>}</div>{feedback("phone")}</div>
              <div className="row g-3 mb-3">
                <div className="col-12 col-sm-6"><label className="form-label" htmlFor="receipt-amount">Payment Amount (₹)</label><input className={`form-control${invalid("amount")}`} id="receipt-amount" type="number" inputMode="decimal" min="0.01" max="999999999.99" step="0.01" value={form.amount} onChange={event => change("amount", event.target.value)} placeholder="5000" required aria-invalid={Boolean(fieldErrors.amount)} aria-describedby={fieldErrors.amount ? "receipt-amount-error" : undefined} />{feedback("amount")}</div>
                <div className="col-12 col-sm-6"><label className="form-label" htmlFor="receipt-paymentDate">Payment Date</label><input className={`form-control${invalid("paymentDate")}`} id="receipt-paymentDate" type="date" value={form.paymentDate} onChange={event => change("paymentDate", event.target.value)} required aria-invalid={Boolean(fieldErrors.paymentDate)} aria-describedby={fieldErrors.paymentDate ? "receipt-paymentDate-error" : undefined} />{feedback("paymentDate")}</div>
              </div>
              <div className="mb-4"><label className="form-label" htmlFor="receipt-receiptNumber">Receipt Number</label><input className={`form-control${invalid("receiptNumber")}`} id="receipt-receiptNumber" value={form.receiptNumber} onChange={event => change("receiptNumber", event.target.value)} maxLength={80} placeholder="TEST-001" required aria-invalid={Boolean(fieldErrors.receiptNumber)} aria-describedby={fieldErrors.receiptNumber ? "receipt-receiptNumber-error" : undefined} />{feedback("receiptNumber")}</div>
              {error && <div className="alert alert-danger receipt-result" role="alert"><div>{error}</div>{uncertain && <p className="small mt-2 mb-0">No automatic resend will occur. Check the recipient's WhatsApp before starting another test.</p>}{metaError && <div className="small mt-2">{metaError.details && <div>{metaError.details}</div>}{metaError.code != null && <div>Meta error code: {metaError.code}{metaError.subcode != null ? ` (${metaError.subcode})` : ""}</div>}{metaError.traceId && <div>Trace ID: {metaError.traceId}</div>}</div>}</div>}
              {result && <div className="alert alert-success receipt-result" role="status"><strong>Accepted by Meta</strong><p className="mb-2">{result.detail}</p><div className="small">Delivery: <strong>Not confirmed</strong></div><div className="small">WhatsApp message ID: <span className="receipt-message-id">{result.messageId}</span></div>{result.logSaved === false && <div className="small mt-2">The activity log could not be updated. Keep this message ID; the receipt will not be resent automatically.</div>}</div>}
              <div className="d-flex flex-wrap gap-2"><button className="btn btn-primary" type="submit" disabled={sending || !ready || Boolean(result) || uncertain}>{sending && <span className="spinner-border spinner-border-sm me-2" aria-hidden="true" />}{sending ? "Sending receipt…" : "Send Test Receipt"}</button><button className="btn btn-outline-secondary" type="button" onClick={reset} disabled={sending}>Reset</button></div>
            </fieldset>
          </form>
        </section>
      </div>
      <div className="col-12 col-xl-6">
        <section className="panel" aria-labelledby="receipt-preview-heading">
          <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3"><h2 className="h5 mb-0" id="receipt-preview-heading">Live WhatsApp message preview</h2><span className="badge text-bg-light">UTILITY · en</span></div>
          <div className="receipt-whatsapp-preview"><div className="receipt-preview-sender"><i className="bi bi-whatsapp" aria-hidden="true" /><div><strong>Vestano Finance</strong><small>+919249536159</small></div></div><div className="receipt-preview-bubble" aria-live="polite" aria-atomic="true">{receiptPreview(form)}</div></div>
          <p className="text-secondary small mt-3 mb-0">Uses the approved vestano_payment_receipt template. Meta acceptance does not confirm delivery. Confirm receipt on the recipient's WhatsApp.</p>
        </section>
      </div>
    </div>
  </div>;
}
