import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { purchasesApi } from "../services/api.js";
import { invoiceDateText, money, quantityText } from "../utils/purchaseInvoice.js";
import { PurchaseWhatsAppStatus } from "../components/PurchaseInvoicePreview.jsx";
import { LoadingPanel, RequestError } from "../components/RequestState.jsx";
import "../styles/purchases.css";

export default function PurchaseHistory() {
  const [params, setParams] = useSearchParams();
  const page = Number(params.get("page") || 1), query = params.get("q") || "";
  const [search, setSearch] = useState(query);
  const [history, setHistory] = useState(null);
  const [error, setError] = useState("");
  const busy = useRef(false);
  const requestVersion = useRef(0);
  const load = useCallback(async () => {
    const version = ++requestVersion.current;
    busy.current = true;
    try { const { data } = await purchasesApi.list({ page, q: query }); if (version === requestVersion.current) { setHistory(data); setError(""); } }
    catch (requestError) { if (version === requestVersion.current) setError(requestError.response?.data?.detail || "Purchase history could not be loaded."); }
    finally { if (version === requestVersion.current) busy.current = false; }
  }, [page, query]);
  useEffect(() => { setHistory(null); void load(); return () => { requestVersion.current++; }; }, [load]);
  useEffect(() => {
    const refresh = () => { if (!document.hidden && !busy.current) void load(); };
    const timer = window.setInterval(refresh, 5000);
    window.addEventListener("focus", refresh);
    return () => { clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, [load]);
  if (!history && !error) return <LoadingPanel label="Loading purchase history" />;
  if (!history) return <RequestError message={error} onRetry={load} />;
  const pages = Math.max(1, Math.ceil(history.total / (history.pageSize || 20)));
  return <div className="purchases-workspace">
    <div className="page-header d-flex flex-wrap justify-content-between align-items-start gap-3 mb-4"><div><div className="eyebrow">Sales · Billing</div><h1 className="h2 mb-2">Purchase history</h1><p className="text-secondary mb-0">Saved invoices, manual product lines, and WhatsApp delivery results.</p></div><Link className="btn btn-primary" to="/purchases/new">New purchase</Link></div>
    <form className="panel d-flex flex-wrap gap-2 mb-4" onSubmit={event => { event.preventDefault(); setParams(search.trim() ? { q: search.trim(), page: "1" } : {}); }}><label className="visually-hidden" htmlFor="purchase-search">Search purchases</label><input className="form-control flex-grow-1" style={{ flexBasis: "16rem", width: "auto" }} id="purchase-search" maxLength={80} placeholder="Invoice number, customer or mobile" value={search} onChange={event => setSearch(event.target.value)} /><button className="btn btn-outline-primary" type="submit">Search</button></form>
    {error && <div className="alert alert-warning" role="alert">{error}</div>}
    {history.results.length === 0 && <section className="panel text-center py-5"><h2 className="h5">No purchases yet</h2><p className="text-secondary">Enter a purchase with your own product names to create the first invoice.</p><Link to="/purchases/new" className="btn btn-primary">New purchase</Link></section>}
    <div className="d-grid gap-3">{history.results.map(purchase => <article className="panel purchase-history-card" key={purchase.id} aria-label={`Invoice ${purchase.invoiceNumber}`}>
      <div className="d-flex flex-wrap justify-content-between align-items-start gap-2"><div><h2 className="h5 mb-1">{purchase.invoiceNumber}</h2><strong>{purchase.customerName}</strong><div className="text-secondary small">{purchase.phone} · {invoiceDateText(purchase.invoiceDate)}</div></div><div className="d-flex flex-wrap gap-2"><span className={`badge text-bg-${purchase.paymentStatus === "Paid" ? "success" : purchase.paymentStatus === "Unpaid" ? "secondary" : "warning"}`}>{purchase.paymentStatus}</span><PurchaseWhatsAppStatus delivery={purchase.whatsapp} /></div></div>
      <details className="mt-3"><summary>Purchased Products · {purchase.items.length} {purchase.items.length === 1 ? "item" : "items"}</summary><ol className="mt-2 mb-0">{purchase.items.map((item, index) => <li key={index}>{item.name} × {quantityText(item.quantity)} @ ₹{money(item.unitPricePaise)} = ₹{money(item.totalPaise)}</li>)}</ol></details>
      <dl className="purchase-history-amounts">{[["Total Amount", purchase.totalPaise], ["Discount", purchase.discountPaise], ["Net Amount", purchase.netPaise], ["Amount Paid", purchase.paidPaise], ["Balance Due", purchase.balancePaise]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>₹{money(value, true)}</dd></div>)}<div><dt>Payment Mode</dt><dd>{purchase.paymentMode}</dd></div><div><dt>Invoice Date</dt><dd>{invoiceDateText(purchase.invoiceDate)}</dd></div><div><dt>WhatsApp Status</dt><dd>{purchase.whatsapp?.status === "unknown" ? "Pending · Unconfirmed" : <PurchaseWhatsAppStatus delivery={purchase.whatsapp} />}</dd></div></dl>
      {purchase.whatsapp?.error?.message && <p className="text-secondary small mb-3">{purchase.whatsapp.error.message}</p>}
      <div className="d-flex flex-wrap gap-2"><Link className="btn btn-outline-primary btn-sm" to={`/purchases/${purchase.id}`}>View Invoice</Link><Link className="btn btn-outline-secondary btn-sm" to={`/purchases/${purchase.id}#resend-invoice`}>Resend WhatsApp Invoice</Link></div>
    </article>)}</div>
    <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mt-4"><span className="text-secondary small">{history.total} purchases · Page {page} of {pages}</span><div className="d-flex gap-2"><button className="btn btn-outline-secondary btn-sm" disabled={page <= 1} onClick={() => setParams({ ...(query ? { q: query } : {}), page: String(page - 1) })}>Previous</button><button className="btn btn-outline-secondary btn-sm" disabled={page >= pages} onClick={() => setParams({ ...(query ? { q: query } : {}), page: String(page + 1) })}>Next</button></div></div>
  </div>;
}
