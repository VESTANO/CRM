import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../hooks/useAuth.jsx";
import { useStoreContext } from "../hooks/useStoreContext.js";
import { purchasesApi } from "../services/api.js";
import { indiaDateInput } from "../utils/indiaTime.js";
import { PAYMENT_MODES, money, paise, purchasePhone, purchaseTotals, validatePurchase } from "../utils/purchaseInvoice.js";
import PurchaseInvoicePreview from "../components/PurchaseInvoicePreview.jsx";
import "../styles/purchases.css";

const emptyItem = () => ({ key: crypto.randomUUID(), name: "", quantity: "1", unitPrice: "" });
const emptyDraft = () => ({ requestId: crypto.randomUUID(), customerName: "", phone: "", invoiceDate: indiaDateInput(), items: [emptyItem()], discount: "0", paid: "0", paymentMode: "Cash", consentConfirmed: false, sendWhatsapp: false });
function readDraft(key) {
  const fresh = emptyDraft();
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || "null");
    if (!saved || typeof saved.requestId !== "string" || !Array.isArray(saved.items) || saved.items.length < 1 || saved.items.length > 200) return fresh;
    return { ...fresh, ...Object.fromEntries(["requestId", "customerName", "phone", "invoiceDate", "discount", "paid", "paymentMode"].filter(name => typeof saved[name] === "string").map(name => [name, saved[name]])),
      consentConfirmed: saved.consentConfirmed === true, sendWhatsapp: saved.sendWhatsapp === true,
      attempted: saved.attempted === true,
      items: saved.items.map(item => ({ key: typeof item?.key === "string" ? item.key : crypto.randomUUID(), name: String(item?.name || ""), quantity: String(item?.quantity ?? "1"), unitPrice: String(item?.unitPrice ?? "") })) };
  } catch { return fresh; }
}

function previewFor(form) {
  const items = form.items.map(item => ({ ...item, name: item.name || "Product name", quantity: item.quantity || "1", unitPrice: item.unitPrice || "0" }));
  try { return { purchase: { ...form, ...purchaseTotals(items, form.discount || "0", form.paid || "0") }, error: "" }; }
  catch (error) {
    let base = { items: [], totalPaise: 0 };
    try { base = purchaseTotals(items, "0", "0"); } catch { /* incomplete row */ }
    let discount = 0, paid = 0;
    try { discount = paise(form.discount || "0"); paid = paise(form.paid || "0"); } catch { /* show validation message */ }
    return { purchase: { ...form, ...base, discountPaise: discount, netPaise: base.totalPaise - discount, paidPaise: paid, balancePaise: base.totalPaise - discount - paid }, error: error.message };
  }
}
const currency = value => `${value < 0 ? "-" : ""}₹${money(Math.abs(value || 0), true)}`;

export default function PurchaseForm() {
  const { user } = useAuth();
  const selectedStore = useStoreContext();
  const key = `crm-purchase-draft:${user.id}:${user.is_superuser ? selectedStore : user.store_id}`;
  return <PurchaseEntry key={key} draftKey={key} />;
}

function PurchaseEntry({ draftKey }) {
  const [form, setForm] = useState(() => readDraft(draftKey));
  const [ready, setReady] = useState(false);
  const [whatsappReady, setWhatsappReady] = useState(false);
  const [setup, setSetup] = useState("Checking the purchase workspace…");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [uncertain, setUncertain] = useState(() => form.attempted === true);
  const [message, setMessage] = useState("");
  const [errors, setErrors] = useState({});
  const [consentLoading, setConsentLoading] = useState(false);
  const consentTouched = useRef(false);
  const navigate = useNavigate();
  const preview = previewFor(form);
  const phone = purchasePhone(form.phone);

  useEffect(() => { try { sessionStorage.setItem(draftKey, JSON.stringify(form)); } catch { /* idempotency still protects the current request */ } }, [draftKey, form]);
  useEffect(() => {
    let active = true;
    purchasesApi.status().then(({ data }) => {
      if (!active) return;
      setReady(data.ready === true); setWhatsappReady(data.whatsappConfigured === true);
      setSetup(data.ready ? data.whatsappConfigured ? "" : "Purchases can be saved. The WhatsApp sender is currently unavailable." : "The purchase workspace is awaiting its backend update.");
    }).catch(() => { if (active) setSetup("The purchase workspace is unavailable. Check your store and CRM connection."); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!phone || uncertain) return;
    let active = true;
    setConsentLoading(true);
    purchasesApi.consent(phone).then(({ data }) => {
      if (active && !consentTouched.current && data.consented === true) setForm(current => ({ ...current, consentConfirmed: true, sendWhatsapp: true }));
    }).catch(() => { /* Explicit consent can still be recorded with the purchase. */ }).finally(() => { if (active) setConsentLoading(false); });
    return () => { active = false; };
  }, [phone, uncertain]);

  function change(name, value) {
    if (savingRef.current || uncertain) return;
    setErrors({}); setMessage("");
    if (name === "phone") { consentTouched.current = false; setForm(current => ({ ...current, phone: value, consentConfirmed: false, sendWhatsapp: false })); }
    else setForm(current => ({ ...current, [name]: value }));
  }
  function changeItem(key, name, value) { change("items", form.items.map(item => item.key === key ? { ...item, [name]: value } : item)); }
  function consent(value) {
    consentTouched.current = true;
    setForm(current => ({ ...current, consentConfirmed: value, sendWhatsapp: value }));
  }
  async function save(retry = false) {
    if (savingRef.current || !ready || uncertain && !retry) return;
    const payload = { ...form, items: form.items.map(({ key, ...item }) => item) };
    try { validatePurchase(payload); } catch (error) { setMessage(error.message); setErrors(error.errors || {}); return; }
    savingRef.current = true; setSaving(true); setMessage(""); setErrors({});
    const attempted = { ...form, attempted: true };
    setForm(attempted);
    try { sessionStorage.setItem(draftKey, JSON.stringify(attempted)); } catch { /* keep the same in-memory ID */ }
    try {
      const { data } = await purchasesApi.create(payload);
      try { sessionStorage.removeItem(draftKey); } catch { /* successful purchases still navigate to their saved invoice */ }
      navigate(`/purchases/${data.id}`, { replace: true, state: { purchaseSaved: true } });
    } catch (error) {
      const status = error.response?.status;
      const ambiguous = !status || [408, 409, 500, 502, 503, 504].includes(status);
      setUncertain(ambiguous);
      if (!ambiguous) setForm(current => ({ ...current, attempted: false }));
      setMessage(ambiguous ? "The purchase outcome is unconfirmed. Check the submission or retry this same purchase; do not start another invoice for it." : error.response?.data?.detail || "The purchase could not be saved.");
      setErrors(error.response?.data?.errors || {});
    } finally { savingRef.current = false; setSaving(false); }
  }
  async function checkSubmission() {
    if (savingRef.current) return;
    savingRef.current = true; setSaving(true);
    try {
      const { data } = await purchasesApi.lookup(form.requestId);
      try { sessionStorage.removeItem(draftKey); } catch { /* the server has already resolved the submission */ }
      navigate(`/purchases/${data.id}`, { replace: true });
    } catch (error) { setMessage(error.response?.status === 404 ? "No saved purchase was found yet. Retry this same submission safely using the button below." : "The submission could not be checked. Keep this draft and retry when connected."); }
    finally { savingRef.current = false; setSaving(false); }
  }
  const feedback = field => errors[field] && <div className="text-danger small mt-1" role="alert">{errors[field].join(" ")}</div>;
  const field = (name, label, type = "text", extra = {}) => <div className="col-12 col-sm-6"><label className="form-label" htmlFor={`purchase-${name}`}>{label}</label><input id={`purchase-${name}`} className="form-control" type={type} value={form[name]} onChange={event => change(name, event.target.value)} required {...extra} />{feedback(name)}</div>;

  return <div className="purchases-workspace">
    <nav aria-label="breadcrumb" className="mb-3"><ol className="breadcrumb mb-0"><li className="breadcrumb-item"><Link to="/purchases">Purchases</Link></li><li className="breadcrumb-item active">New purchase</li></ol></nav>
    <div className="page-header mb-4"><div><div className="eyebrow">Sales · Billing</div><h1 className="h2 mb-2">New purchase</h1><p className="text-secondary mb-0">Enter products manually, review the invoice, and save the purchase.</p></div></div>
    {setup && <div className="alert alert-warning" role="status">{setup}</div>}
    {message && <div className="alert alert-warning" role="alert">{message}</div>}
    {uncertain && <div className="panel mb-4"><p className="mb-3">This draft keeps its original submission ID to prevent duplicate purchases.</p><div className="d-flex flex-wrap gap-2"><button className="btn btn-outline-primary" onClick={checkSubmission} disabled={saving}>Check submission</button><button className="btn btn-primary" onClick={() => save(true)} disabled={saving || !ready}>Retry same purchase</button><Link className="btn btn-outline-secondary" to="/purchases">View purchase history</Link></div></div>}
    <form onSubmit={event => { event.preventDefault(); save(); }} aria-busy={saving}>
      <fieldset disabled={saving || uncertain}>
        <section className="panel mb-4" aria-labelledby="purchase-customer-heading"><h2 className="h5 mb-3" id="purchase-customer-heading">Customer details</h2><div className="row g-3">
          {field("customerName", "Customer Name", "text", { maxLength: 120, autoComplete: "name" })}
          {field("phone", "Customer WhatsApp Number", "tel", { maxLength: 24, autoComplete: "tel", placeholder: "9876543210" })}
          <div className="col-12 col-sm-6"><label className="form-label" htmlFor="purchase-invoice-number">Invoice Number</label><input id="purchase-invoice-number" className="form-control" value="Automatically generated when saved" readOnly /></div>
          {field("invoiceDate", "Invoice Date", "date")}
        </div>{phone && <p className="form-text mb-0 mt-2">WhatsApp recipient: {phone}</p>}</section>
        <section className="panel mb-4" aria-labelledby="purchase-products-heading"><div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3"><h2 className="h5 mb-0" id="purchase-products-heading">Products</h2><span className="text-secondary small">Every product is entered manually</span></div>
          <div className="purchase-item-labels" aria-hidden="true"><span>No.</span><span>Product Name</span><span>Quantity</span><span>Unit Price (₹)</span><span>Total Amount</span><span /></div>
          {form.items.map((item, index) => {
            let total = 0;
            try { total = purchaseTotals([{ name: item.name || "Product name", quantity: item.quantity || "1", unitPrice: item.unitPrice || "0" }]).totalPaise; } catch { /* invalid rows show validation at submit */ }
            return <div className="purchase-item-row" key={item.key} role="group" aria-label={`Product ${index + 1}`}><span className="purchase-item-number">{index + 1}</span>
              <div><label className="form-label purchase-mobile-label" htmlFor={`product-${item.key}-name`}>Product Name</label><input id={`product-${item.key}-name`} className="form-control" aria-label={`Product ${index + 1} name`} value={item.name} onChange={event => changeItem(item.key, "name", event.target.value)} maxLength={200} placeholder="Enter product name" required />{feedback(`items.${index}.name`)}</div>
              <div><label className="form-label purchase-mobile-label" htmlFor={`product-${item.key}-quantity`}>Quantity</label><input id={`product-${item.key}-quantity`} className="form-control" aria-label={`Product ${index + 1} quantity`} type="number" inputMode="decimal" min="0.001" max="1000000" step="0.001" value={item.quantity} onChange={event => changeItem(item.key, "quantity", event.target.value)} required />{feedback(`items.${index}.quantity`)}</div>
              <div><label className="form-label purchase-mobile-label" htmlFor={`product-${item.key}-price`}>Unit Price (₹)</label><input id={`product-${item.key}-price`} className="form-control" aria-label={`Product ${index + 1} unit price`} type="number" inputMode="decimal" min="0" max="999999999.99" step="0.01" value={item.unitPrice} onChange={event => changeItem(item.key, "unitPrice", event.target.value)} required />{feedback(`items.${index}.unitPrice`)}</div>
              <output className="purchase-line-total" aria-label={`Product ${index + 1} total`}>{currency(total)}</output><button className="btn btn-outline-danger btn-sm" type="button" onClick={() => change("items", form.items.filter(row => row.key !== item.key))} disabled={form.items.length === 1} aria-label={`Remove product ${index + 1}`}>Remove</button>
            </div>;
          })}{feedback("items")}<button className="btn btn-outline-primary mt-3" type="button" onClick={() => change("items", [...form.items, emptyItem()])} disabled={form.items.length >= 200}>+ Add Product</button>
        </section>
        <div className="row g-4 align-items-start"><div className="col-12 col-xl-6"><section className="panel mb-4" aria-labelledby="purchase-payment-heading"><h2 className="h5 mb-3" id="purchase-payment-heading">Payment details</h2>
          <div className="row g-3">{field("discount", "Discount Amount (₹)", "number", { min: "0", step: "0.01" })}{field("paid", "Amount Paid (₹)", "number", { min: "0", step: "0.01" })}<div className="col-12"><label className="form-label" htmlFor="purchase-payment-mode">Payment Mode</label><select id="purchase-payment-mode" className="form-select" value={form.paymentMode} onChange={event => change("paymentMode", event.target.value)}>{PAYMENT_MODES.map(mode => <option key={mode}>{mode}</option>)}</select>{feedback("paymentMode")}</div></div>
          <dl className="purchase-totals mt-4">{[["Total Amount", preview.purchase.totalPaise], ["Discount", preview.purchase.discountPaise], ["Net Amount", preview.purchase.netPaise], ["Amount Paid", preview.purchase.paidPaise], ["Balance Due", preview.purchase.balancePaise]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd><output aria-label={label}>{currency(value)}</output></dd></div>)}</dl>
          {preview.error && <div className="alert alert-warning" role="status">{preview.error}</div>}
          <div className="form-check mb-3"><input className="form-check-input" id="purchase-consent" type="checkbox" checked={form.consentConfirmed} onChange={event => consent(event.target.checked)} disabled={consentLoading} /><label className="form-check-label" htmlFor="purchase-consent">Customer has consented to WhatsApp invoices</label><div className="form-text">Confirm the customer's permission. Consent is recorded when the purchase is saved.{consentLoading ? " Checking consent on file…" : ""}</div></div>{feedback("consentConfirmed")}
          <div className="form-check mb-4"><input className="form-check-input" id="purchase-send-whatsapp" type="checkbox" checked={form.sendWhatsapp} onChange={event => change("sendWhatsapp", event.target.checked)} disabled={!form.consentConfirmed || !whatsappReady} /><label className="form-check-label" htmlFor="purchase-send-whatsapp">Send invoice via WhatsApp</label></div>
          <div className="d-flex flex-wrap gap-2"><button className="btn btn-primary" type="submit" disabled={saving || !ready || uncertain}>{saving && <span className="spinner-border spinner-border-sm me-2" aria-hidden="true" />}{saving ? "Saving purchase…" : "Submit Purchase"}</button><Link className="btn btn-outline-secondary" to="/purchases">Purchase history</Link></div>
        </section></div><div className="col-12 col-xl-6"><PurchaseInvoicePreview purchase={preview.purchase} error={preview.error} /></div></div>
      </fieldset>
    </form>
  </div>;
}
