import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { PurchaseError, validatePurchase, purchaseTotals, purchasePhone, money, invoiceParameters, renderPurchaseInvoice, invoiceMessageWarning } from "../../supabase/functions/_shared/purchase-invoice-domain.js";
import { handlePurchases, dispatchPurchaseInvoices, purchaseInvoiceMessage, invoiceDispatchAuthorized } from "../../supabase/functions/_shared/crm-purchases.ts";
import { handlePurchaseInvoiceWebhook, validMetaSignature } from "../../supabase/functions/_shared/purchase-invoice-webhook.ts";

const migration = readFileSync(new URL("../../supabase/migrations/20261230055052_purchase_invoices.sql", import.meta.url), "utf8");
const actor = "11111111-1111-4111-8111-111111111111", employee = "22222222-2222-4222-8222-222222222222", superAdmin = "55555555-5555-4555-8555-555555555555";
const store = "33333333-3333-4333-8333-333333333333", otherStore = "44444444-4444-4444-8444-444444444444";
const context = { user: { id: actor }, profile: { role: "admin", store_id: store } };
const draft = (overrides = {}) => ({ requestId: randomUUID(), customerName: "Invoice Test Customer", phone: "9876543210", invoiceDate: "2026-12-30", items: [{ name: "Manually entered item A", quantity: "2", unitPrice: "250" }, { name: "Manually entered item B", quantity: "1", unitPrice: "350" }, { name: "Manually entered item C", quantity: "3", unitPrice: "150" }], discount: "100", paid: "500", paymentMode: "UPI", consentConfirmed: true, sendWhatsapp: true, ...overrides });

test("internal invoice dispatch requires the private scheduler token and gateway bearer", () => {
  const request = headers => new Request("https://example.test/internal/purchase-invoice-dispatch", { method: "POST", headers });
  const scheduler = { Authorization: "Bearer gateway-verified-scheduler-jwt", "X-Reminder-Dispatch-Token": "private-test-token" };
  assert.equal(invoiceDispatchAuthorized(request(scheduler), "private-test-token"), true);
  assert.equal(invoiceDispatchAuthorized(request(scheduler), ""), false);
  assert.equal(invoiceDispatchAuthorized(request(scheduler), "different-test-token"), false);
  assert.equal(invoiceDispatchAuthorized(request({ Authorization: scheduler.Authorization }), "private-test-token"), false);
  assert.equal(invoiceDispatchAuthorized(request({ "X-Reminder-Dispatch-Token": scheduler["X-Reminder-Dispatch-Token"] }), "private-test-token"), false);
  const config = readFileSync(new URL("../../supabase/config.toml", import.meta.url), "utf8");
  assert.match(config, /\[functions\.crm-api\]\s*verify_jwt\s*=\s*true/);
});

test("manual products and integer paise produce accurate full, partial, credit and discount invoices", () => {
  const values = validatePurchase(draft());
  assert.equal(values.totalPaise, 130000);
  assert.equal(values.discountPaise, 10000);
  assert.equal(values.netPaise, 120000);
  assert.equal(values.paidPaise, 50000);
  assert.equal(values.balancePaise, 70000);
  assert.equal(values.paymentStatus, "Partially Paid");
  assert.equal(validatePurchase(draft({ paid: "1200" })).paymentStatus, "Paid");
  assert.equal(validatePurchase(draft({ paid: "0", paymentMode: "Credit" })).paymentStatus, "Unpaid");
  const fractional = purchaseTotals([{ name: "Weighed manual item", quantity: "0.125", unitPrice: "0.12" }], "0", "0");
  assert.equal(fractional.totalPaise, 2, "Line totals round half up to one paise");
  assert.equal(purchaseTotals([{ name: "Fractional product", quantity: ".125", unitPrice: ".12" }]).totalPaise, 2);
  assert.equal(money(123456789, true), "12,34,567.89");
});

test("the approved purchase template receives exactly ten positional parameters without newlines", () => {
  const invoice = { ...validatePurchase(draft()), invoiceNumber: "INV-20261230-00000001" };
  const p = invoiceParameters(invoice);
  assert.deepEqual(p.slice(0, 3), ["Invoice Test Customer", "INV-20261230-00000001", "30/12/2026"]);
  assert.equal(p[3], "1. Manually entered item A × 2 @ ₹250 = ₹500 | 2. Manually entered item B × 1 @ ₹350 = ₹350 | 3. Manually entered item C × 3 @ ₹150 = ₹450");
  assert.deepEqual(p.slice(4), ["1,300", "100", "1,200", "500", "700", "UPI"]);
  assert.equal(p.some(value => /[\r\n\t]/.test(value)), false);
  assert.equal(p.slice(4, 9).some(value => value.includes("₹")), false);
  const payload = purchaseInvoiceMessage(invoice, "job-test-id");
  assert.equal(payload.to, "919876543210");
  assert.equal(payload.template.name, "vestano_purchase_invoice");
  assert.equal(payload.template.language.code, "en");
  assert.equal(payload.template.components[0].parameters.length, 10);
  assert.equal(payload.biz_opaque_callback_data, "job-test-id");
  assert.match(renderPurchaseInvoice(invoice), /Thank you for your purchase\./);
  assert.match(renderPurchaseInvoice(invoice), /Thank you for shopping with us\.$/);
});

test("numbers normalize India prefixes exactly once and product parameters stay on one line", () => {
  for (const value of ["9876543210", "919876543210", "+91 98765 43210", "00919876543210", "09876543210"]) assert.equal(purchasePhone(value), "+919876543210");
  for (const value of ["+91919876543210", "not-a-number", "1234567890", "+15555555555"]) assert.equal(purchasePhone(value), "");
  const values = validatePurchase(draft({ items: [{ name: "Manual\nitem\twith   spaces", quantity: "1", unitPrice: "10" }], discount: "0", paid: "0" }));
  assert.equal(values.items[0].name, "Manual item with spaces");
  assert.equal(invoiceParameters(values)[3].includes("\n"), false);
});

test("financial and customer validation rejects unsafe values before persistence", () => {
  for (const patch of [{ customerName: "" }, { phone: "123" }, { invoiceDate: "2026-02-30" }, { requestId: "bad" }, { paymentMode: "Crypto" }, { discount: "1300.01" }, { paid: "1200.01" }, { paid: "-1" }, { discount: "0.001" }, { consentConfirmed: false }, { items: [] }]) assert.throws(() => validatePurchase(draft(patch)), PurchaseError);
  for (const quantity of ["0", "-1", "1.0001", "1e3", "1000000.001"]) assert.throws(() => validatePurchase(draft({ items: [{ name: "Manual item", quantity, unitPrice: "1" }], discount: "0", paid: "0" })), PurchaseError);
  for (const unitPrice of ["-1", "0.001", "NaN", "1e3"]) assert.throws(() => validatePurchase(draft({ items: [{ name: "Manual item", quantity: "1", unitPrice }], discount: "0", paid: "0" })), PurchaseError);
});

test("large product lists stay complete and produce a clear WhatsApp length warning", () => {
  const values = validatePurchase(draft({ items: Array.from({ length: 200 }, (_, i) => ({ name: `${i + 1} ${"Manual item ".repeat(16)}`.slice(0, 200), quantity: "1", unitPrice: "1" })), discount: "0", paid: "0" }));
  assert.equal(values.items.length, 200);
  assert.match(invoiceMessageWarning(values), /complete invoice exceeds/);
  assert.equal(invoiceParameters(values)[3].split(" | ").length, 200);
});

async function database() {
  const db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create table public.crm_stores(id uuid primary key,features jsonb not null);
    create table public.profiles(id uuid primary key,store_id uuid,role text,active boolean);
    create table public.crm_datasets(id bigint primary key,store_id uuid,owner_id uuid);
    create table public.crm_customer_records(id bigint primary key,dataset_id bigint);
    create table public.crm_manual_clients(id bigint primary key,store_id uuid,owner_id uuid,client_name text);
    grant select on public.profiles,public.crm_stores,public.crm_datasets,public.crm_customer_records,public.crm_manual_clients to service_role;
    insert into public.crm_stores values('${store}','{"sales":true}'),('${otherStore}','{"sales":true}');
    insert into public.profiles values('${actor}','${store}','admin',true),('${employee}','${store}','employee',true),('${superAdmin}',null,'super_admin',true);
    insert into public.crm_manual_clients values(1,'${store}','${actor}','Original client'),(2,'${otherStore}','${actor}','Other-store client');
  `);
  await db.exec(migration);
  const client = {
    rpc: async (name, args = {}) => {
      try {
        const keys = Object.keys(args), values = Object.values(args).map(value => value && typeof value === "object" ? JSON.stringify(value) : value);
        const fn = `public.${name}(${keys.map((key, index) => `${key}=>$${index + 1}`).join(",")})`;
        const result = await db.query(name === "crm_claim_purchase_invoice_jobs" ? `select * from ${fn}` : `select ${fn} as value`, values);
        return { data: name === "crm_claim_purchase_invoice_jobs" ? result.rows : result.rows[0]?.value, error: null };
      } catch (error) { return { data: null, error: { code: error.code, message: error.message } }; }
    },
    from: table => {
      let columns = "*";
      const conditions = [], values = [];
      const builder = {
        select: value => { columns = value; return builder; },
        eq: (field, value) => { values.push(value); conditions.push(`${field}=$${values.length}`); return builder; },
        maybeSingle: async () => {
          try { return { data: (await db.query(`select ${columns} from public.${table} where ${conditions.join(" and ")}`, values)).rows[0] || null, error: null }; }
          catch (error) { return { error }; }
        },
      };
      return builder;
    },
  };
  const hash = value => createHash("sha256").update(value).digest("hex");
  const create = async (body = draft(), who = actor, target = store) => {
    const values = validatePurchase(body);
    const result = await client.rpc("crm_create_purchase", { p_actor: who, p_store: target, p_id: values.requestId, p_hash: hash(JSON.stringify(values)), p_values: values });
    if (result.error) throw Object.assign(new Error(result.error.message), result.error);
    return result.data;
  };
  const fetchCalls = [], tasks = [];
  const deps = {
    client, hash: async value => hash(value), getToken: () => "fake-whatsapp-token", getDispatchToken: () => "fake-dispatch-token", webhookConfigured: () => false,
    requireStoreContext: ctx => ctx.profile.store_id || ctx.activeStoreId,
    defer: task => tasks.push(task),
    fetch: async (url, options) => { fetchCalls.push({ url, body: JSON.parse(options.body), authorization: options.headers.Authorization }); return new Response(JSON.stringify({ messages: [{ id: `wamid.test-${fetchCalls.length}` }] })); },
  };
  return { db, client, create, deps, fetchCalls, tasks, hash, close: async () => { await Promise.allSettled(tasks); await db.close(); } };
}

test("purchase transaction saves every manual line, invoice totals, consent and outbox atomically", async () => {
  const app = await database();
  try {
    await app.db.exec("set role service_role;");
    const body = draft(), doc = await app.create(body);
    assert.match(doc.invoiceNumber, /^INV-20261230-\d{8}$/);
    assert.equal(doc.items.length, 3);
    assert.equal(doc.netPaise, 120000);
    assert.equal(doc.whatsapp.status, "pending");
    assert.equal(doc.currentConsent, true);
    assert.equal((await app.db.query("select count(*)::integer as count from public.crm_purchase_items")).rows[0].count, 3);
    const same = await app.create(body);
    assert.equal(same.id, doc.id);
    assert.equal(same.replayed, true);
    assert.equal((await app.db.query("select count(*)::integer as count from public.crm_purchase_invoice_outbox")).rows[0].count, 1);
    await assert.rejects(app.create({ ...body, paid: "600" }), /submission ID/);
    await assert.rejects(app.create(draft({ manualClientId: 2 })), /Customer not accessible/);
    const values = validatePurchase(draft()); values.discountPaise = 99999999999;
    const invalid = await app.client.rpc("crm_create_purchase", { p_actor: actor, p_store: store, p_id: values.requestId, p_hash: app.hash("invalid financial input"), p_values: values });
    assert.equal(invalid.error.code, "22023");
    assert.equal((await app.db.query("select count(*)::integer as count from public.crm_purchases")).rows[0].count, 1);
    await assert.rejects(app.db.query("update public.crm_purchases set customer_name='Changed'"), /permission denied/);
  } finally { await app.close(); }
});

test("full, partial, credit and opt-out purchases preserve payment status without unwanted jobs", async () => {
  const app = await database();
  try {
    const full = await app.create(draft({ paid: "1200", sendWhatsapp: false }));
    const partial = await app.create(draft({ sendWhatsapp: false }));
    const credit = await app.create(draft({ paid: "0", paymentMode: "Credit", consentConfirmed: false, sendWhatsapp: false }));
    assert.deepEqual([full.paymentStatus, partial.paymentStatus, credit.paymentStatus], ["Paid", "Partially Paid", "Unpaid"]);
    assert.equal(credit.balancePaise, 120000);
    assert.equal(credit.whatsapp.status, "not_sent");
    assert.equal((await app.db.query("select count(*)::integer as count from public.crm_purchase_invoice_outbox")).rows[0].count, 0);
    assert.equal(new Set([full.invoiceNumber, partial.invoiceNumber, credit.invoiceNumber]).size, 3);
    await app.db.exec("select setval('public.crm_purchase_invoice_sequence',100000000);");
    assert.match((await app.create(draft({ sendWhatsapp: false }))).invoiceNumber, /100000001$/);
  } finally { await app.close(); }
});

test("history and direct invoices respect store, ownership, active-user and Sales permissions", async () => {
  const app = await database();
  try {
    const adminDoc = await app.create(draft({ sendWhatsapp: false }));
    const ownDoc = await app.create(draft({ sendWhatsapp: false }), employee);
    const list = await app.client.rpc("crm_list_purchases", { p_actor: employee, p_store: store, p_page: 1, p_query: "" });
    assert.equal(list.data.total, 1);
    assert.equal(list.data.results[0].id, ownDoc.id);
    assert.equal((await app.client.rpc("crm_get_purchase", { p_actor: employee, p_store: store, p_id: adminDoc.id })).error.code, "P0002");
    await assert.rejects(app.create(draft(), actor, otherStore), /not accessible/);
    assert.equal((await app.client.rpc("crm_get_purchase", { p_actor: superAdmin, p_store: store, p_id: adminDoc.id })).data.id, adminDoc.id);
    await app.db.query("update public.profiles set active=false where id=$1", [employee]);
    await assert.rejects(app.create(draft(), employee), /not accessible/);
    await app.db.query("update public.crm_stores set features='{\"sales\":false}' where id=$1", [store]);
    await assert.rejects(app.create(draft()), /not accessible/);
    await app.db.exec("set role authenticated;");
    await assert.rejects(app.db.query("select * from public.crm_purchases"), /permission denied/);
    await assert.rejects(app.db.query("select public.crm_purchase_invoice_ready()"), /permission denied/);
  } finally { await app.close(); }
});

test("automatic dispatch uses the committed snapshot, sends once, and records acceptance without delivery", async () => {
  const app = await database();
  try {
    const body = draft({ manualClientId: 1 }), doc = await app.create(body);
    await app.db.exec("update public.crm_manual_clients set client_name='Changed after purchase' where id=1;");
    await Promise.all([dispatchPurchaseInvoices(app.deps), dispatchPurchaseInvoices(app.deps)]);
    assert.equal(app.fetchCalls.length, 1);
    assert.equal(app.fetchCalls[0].url, "https://graph.facebook.com/v27.0/1054100127779830/messages");
    assert.equal(app.fetchCalls[0].body.template.components[0].parameters[0].text, "Invoice Test Customer");
    assert.equal(app.fetchCalls[0].body.template.components[0].parameters[3].text.split(" | ").length, 3);
    const saved = (await app.client.rpc("crm_get_purchase", { p_actor: actor, p_store: store, p_id: doc.id })).data;
    assert.equal(saved.whatsapp.status, "accepted");
    assert.equal(saved.whatsapp.messageId, "wamid.test-1");
    await app.create(body);
    await dispatchPurchaseInvoices(app.deps);
    assert.equal(app.fetchCalls.length, 1);
    assert.equal(saved.items.length, 3);
  } finally { await app.close(); }
});

for (const failure of ["reject", "timeout", "server", "missingId"]) test(`provider ${failure} preserves the purchase and never duplicates ambiguous sends`, async () => {
  const app = await database();
  try {
    const doc = await app.create();
    let calls = 0;
    app.deps.fetch = async () => {
      calls++;
      if (failure === "timeout") throw new Error("timed out");
      if (failure === "missingId") return new Response(JSON.stringify({ messages: [] }));
      return new Response(JSON.stringify({ error: { message: "Template issue fake-whatsapp-token", code: 132001, error_data: { details: "Actual-style Meta diagnostic" } } }), { status: failure === "server" ? 500 : 400 });
    };
    await dispatchPurchaseInvoices(app.deps);
    await dispatchPurchaseInvoices(app.deps);
    const saved = (await app.client.rpc("crm_get_purchase", { p_actor: actor, p_store: store, p_id: doc.id })).data;
    assert.equal(saved.items.length, 3);
    assert.equal(saved.whatsapp.status, failure === "reject" ? "failed" : "unknown");
    assert.equal(JSON.stringify(saved.whatsapp.error).includes("fake-whatsapp-token"), false);
    assert.equal(calls, 1);
    assert.equal((await app.db.query("select count(*)::integer as count from public.crm_purchases")).rows[0].count, 1);
  } finally { await app.close(); }
});

test("rate-limit retries are bounded and worker lease expiry never resends", async () => {
  const app = await database();
  try {
    await app.create();
    let calls = 0;
    app.deps.fetch = async () => { calls++; return new Response(JSON.stringify({ error: { message: "Rate limited", code: 4 } }), { status: 429 }); };
    await dispatchPurchaseInvoices(app.deps);
    assert.equal(calls, 1);
    await dispatchPurchaseInvoices(app.deps);
    assert.equal(calls, 1, "Backoff prevents immediate retry");
    await app.db.exec("update public.crm_purchase_invoice_outbox set next_attempt_at=now()-interval '1 second',attempt_count=2;");
    await dispatchPurchaseInvoices(app.deps);
    assert.equal((await app.db.query("select status from public.crm_purchase_invoice_outbox")).rows[0].status, "failed");
    const next = await app.create(draft());
    await app.client.rpc("crm_claim_purchase_invoice_jobs", { p_limit: 1, p_job: next.whatsapp.jobId });
    await app.db.query("update public.crm_purchase_invoice_outbox set processing_at=now()-interval '3 minutes' where id=$1", [next.whatsapp.jobId]);
    await dispatchPurchaseInvoices(app.deps);
    assert.equal(calls, 2);
    assert.equal((await app.db.query("select status from public.crm_purchase_invoice_outbox where id=$1", [next.whatsapp.jobId])).rows[0].status, "unknown");
  } finally { await app.close(); }
});

test("oversized invoices and withdrawn consent keep full purchases without contacting Meta", async () => {
  const app = await database();
  try {
    const big = await app.create(draft({ items: Array.from({ length: 200 }, (_, i) => ({ name: `${i} ${"manual product ".repeat(14)}`.slice(0, 200), quantity: "1", unitPrice: "1" })), discount: "0", paid: "0" }));
    await dispatchPurchaseInvoices(app.deps);
    assert.equal(app.fetchCalls.length, 0);
    assert.equal((await app.db.query("select count(*)::integer as count from public.crm_purchase_items where purchase_id=$1", [big.id])).rows[0].count, 200);
    assert.match((await app.db.query("select error_details from public.crm_purchase_invoice_outbox where purchase_id=$1", [big.id])).rows[0].error_details.message, /exceeds/);
    await app.create(draft());
    await app.db.exec("update public.crm_whatsapp_consents set consented=false;");
    await dispatchPurchaseInvoices(app.deps);
    assert.equal(app.fetchCalls.length, 0);
  } finally { await app.close(); }
});

test("manual resend requires consent, confirmation and a stable request ID", async () => {
  const app = await database();
  try {
    const doc = await app.create(draft({ sendWhatsapp: false, consentConfirmed: false }));
    const args = { p_actor: actor, p_store: store, p_purchase: doc.id, p_request: randomUUID(), p_confirmed: false, p_consent: false };
    assert.equal((await app.client.rpc("crm_resend_purchase_invoice", args)).error.code, "22023");
    args.p_confirmed = true;
    assert.equal((await app.client.rpc("crm_resend_purchase_invoice", args)).error.code, "22023");
    args.p_consent = true;
    const queued = await app.client.rpc("crm_resend_purchase_invoice", args);
    assert.equal(queued.data.whatsapp.status, "pending");
    assert.equal((await app.client.rpc("crm_resend_purchase_invoice", args)).data.replayed, true);
    assert.equal((await app.client.rpc("crm_resend_purchase_invoice", { ...args, p_request: randomUUID() })).error.code, "PT429");
    await dispatchPurchaseInvoices(app.deps);
    assert.equal(app.fetchCalls.length, 1);
    assert.equal((await app.client.rpc("crm_resend_purchase_invoice", args)).data.replayed, true);
    assert.equal((await app.db.query("select count(*)::integer as count from public.crm_purchase_invoice_outbox")).rows[0].count, 1);
  } finally { await app.close(); }
});

test("the purchase API defers sending only after the save transaction has committed", async () => {
  const app = await database();
  try {
    const body = draft();
    const saved = await handlePurchases(context, new Request("http://local/purchases", { method: "POST" }), ["purchases"], new URLSearchParams(), body, app.deps);
    assert.equal(saved.status, 201);
    assert.equal((await app.db.query("select count(*)::integer as count from public.crm_purchases")).rows[0].count, 1);
    await Promise.all(app.tasks);
    const history = await handlePurchases(context, new Request("http://local/purchases"), ["purchases"], new URLSearchParams(), {}, app.deps);
    assert.equal(history.body.total, 1);
    await assert.rejects(handlePurchases(context, new Request("http://local/purchases", { method: "PATCH" }), ["purchases", saved.body.id], new URLSearchParams(), { items: [] }, app.deps), { status: 405 });
    assert.equal(app.fetchCalls.length, 1);
  } finally { await app.close(); }
});

test("only signed CRM delivery events update matching message IDs, with monotonic statuses", async () => {
  const app = await database();
  try {
    const doc = await app.create(); await dispatchPurchaseInvoices(app.deps);
    const secret = "fake-meta-app-secret";
    const deps = { client: app.client, getAppSecret: () => secret, getVerifyToken: () => "fake-verify", getToken: () => "fake-whatsapp-token" };
    const eventBody = (status, changes = {}) => ({ object: "whatsapp_business_account", entry: [{ id: "932232156044724", changes: [{ field: "messages", value: { metadata: { phone_number_id: "1054100127779830" }, statuses: [{ id: "wamid.test-1", recipient_id: "919876543210", timestamp: String(Math.floor(Date.now() / 1000)), status, biz_opaque_callback_data: doc.whatsapp.jobId, ...changes }] } }] }] });
    const sendEvent = async (body, signatureOverride) => {
      const raw = JSON.stringify(body), signature = signatureOverride || `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
      return handlePurchaseInvoiceWebhook(new Request("https://crm/webhook", { method: "POST", headers: { "X-Hub-Signature-256": signature }, body: raw }), deps);
    };
    assert.equal(await validMetaSignature("test", "sha256=" + "0".repeat(64), secret), false);
    assert.equal((await sendEvent(eventBody("delivered"), "sha256=" + "0".repeat(64))).status, 401);
    const delivered = eventBody("delivered");
    assert.equal((await (await sendEvent(delivered)).json()).applied, 1);
    assert.equal((await (await sendEvent(delivered)).json()).applied, 0);
    await sendEvent(eventBody("sent", { timestamp: String(Math.floor(Date.now() / 1000) - 60) }));
    assert.equal((await app.client.rpc("crm_get_purchase", { p_actor: actor, p_store: store, p_id: doc.id })).data.whatsapp.status, "delivered");
    await sendEvent(eventBody("read")); await sendEvent(eventBody("failed"));
    assert.equal((await app.client.rpc("crm_get_purchase", { p_actor: actor, p_store: store, p_id: doc.id })).data.whatsapp.status, "read");
    const wrongSender = eventBody("read"); wrongSender.entry[0].changes[0].value.metadata.phone_number_id = "UVPRO-SENDER";
    assert.equal((await (await sendEvent(wrongSender)).json()).applied, 0);
    assert.equal((await (await sendEvent(eventBody("read", { recipient_id: "919999999999" }))).json()).applied, 0);
    assert.equal((await handlePurchaseInvoiceWebhook(new Request("https://crm/webhook?hub.mode=subscribe&hub.verify_token=fake-verify&hub.challenge=12345"), deps)).status, 200);
  } finally { await app.close(); }
});

test("a background scheduling failure does not turn a committed purchase into a failed submission", async () => {
  const app = await database();
  try {
    app.deps.defer = task => { app.tasks.push(task); throw new Error("Runtime scheduling unavailable"); };
    const result = await handlePurchases(context, new Request("http://local/purchases", { method: "POST" }), ["purchases"], new URLSearchParams(), draft(), app.deps);
    assert.equal(result.status, 201);
    assert.equal((await app.db.query("select count(*)::integer as count from public.crm_purchases")).rows[0].count, 1);
  } finally { await app.close(); }
});

test("delivery events arriving before the send response remain delivered after finalization", async () => {
  const app = await database();
  try {
    const doc = await app.create();
    const claimed = (await app.client.rpc("crm_claim_purchase_invoice_jobs", { p_limit: 1, p_job: doc.whatsapp.jobId })).data[0];
    const event = await app.client.rpc("crm_apply_purchase_invoice_status", { p_message: "wamid.early", p_job: claimed.id, p_recipient: "919876543210", p_status: "delivered", p_at: new Date().toISOString(), p_error: null });
    assert.equal(event.data, true);
    const finish = await app.client.rpc("crm_finish_purchase_invoice_job", { p_job: claimed.id, p_claim: claimed.claim_token, p_status: "accepted", p_message_id: "wamid.early", p_error: null });
    assert.equal(finish.data, true);
    const final = (await app.client.rpc("crm_get_purchase", { p_actor: actor, p_store: store, p_id: doc.id })).data;
    assert.equal(final.whatsapp.status, "delivered");
    assert.equal(final.whatsapp.messageId, "wamid.early");
  } finally { await app.close(); }
});

test("webhook authentication fails closed for missing secrets, invalid signatures and oversized bodies", async () => {
  let calls = 0;
  const deps = { client: { rpc: async () => { calls++; return { data: true }; } }, getAppSecret: () => "test-app-secret", getVerifyToken: () => "test-verify", getToken: () => "fake-token" };
  const signed = text => `sha256=${createHmac("sha256", deps.getAppSecret()).update(text).digest("hex")}`;
  assert.equal((await handlePurchaseInvoiceWebhook(new Request("https://crm/hook", { method: "POST", body: "{}" }), deps)).status, 401);
  assert.equal((await handlePurchaseInvoiceWebhook(new Request("https://crm/hook", { method: "POST", body: "{}" }), { ...deps, getAppSecret: () => "" })).status, 503);
  assert.equal((await handlePurchaseInvoiceWebhook(new Request("https://crm/hook", { method: "POST", headers: { "Content-Length": "524289" }, body: "{}" }), deps)).status, 413);
  assert.equal((await handlePurchaseInvoiceWebhook(new Request("https://crm/hook", { method: "POST", headers: { "X-Hub-Signature-256": signed("{") }, body: "{" }), deps)).status, 400);
  assert.equal((await handlePurchaseInvoiceWebhook(new Request("https://crm/hook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=123"), deps)).status, 403);
  const utf8 = new TextEncoder().encode('{"customer":"നന്ദി"}');
  assert.equal(await validMetaSignature(utf8, signed(Buffer.from(utf8)), deps.getAppSecret()), true);
  assert.equal(calls, 0);
});
