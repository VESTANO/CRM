import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { PaymentReceiptError, normalizeReceiptPhone, validatePaymentReceipt, paymentReceiptMessage, sendPaymentReceiptTest } from "../../supabase/functions/_shared/crm-payment-receipt.ts";
import { receiptPhone, receiptAmount, receiptDate, receiptPreview } from "./utils/paymentReceipt.js";

const actor = "11111111-1111-4111-8111-111111111111";
const store = "33333333-3333-4333-8333-333333333333";
const ctx = { user: { id: actor }, profile: { role: "admin", store_id: store } };
const form = () => ({ customerName: "Rahul", phone: "9876543210", amount: "5000", receiptNumber: "TEST-001", paymentDate: "2026-12-29", requestId: randomUUID() });
const migration = readFileSync(new URL("../../supabase/migrations/20261230045812_payment_receipt_tests.sql", import.meta.url), "utf8");

test("receipt template uses the existing CRM sender and exact four parameters", () => {
  const receipt = validatePaymentReceipt(form());
  assert.deepEqual(paymentReceiptMessage(receipt), {
    messaging_product: "whatsapp", to: "919876543210", type: "template",
    template: { name: "vestano_payment_receipt", language: { code: "en" }, components: [
      { type: "body", parameters: ["Rahul", "5,000", "TEST-001", "29/12/2026"].map(text => ({ type: "text", text })) },
    ] },
  });
  assert.equal(receiptPreview(form()), "Dear Rahul,\n\nWe have successfully received your payment of ₹5,000.\n\nReceipt No: TEST-001\nPayment Date: 29/12/2026\n\nThank you for your payment.\n\nVestano Finance");
});

test("Indian phone normalization and amount/date formatting agree in preview and backend", () => {
  for (const phone of ["9876543210", "+91 98765-43210", "919876543210", "0091 9876543210", "09876543210"]) {
    assert.equal(normalizeReceiptPhone(phone), "+919876543210");
    assert.equal(receiptPhone(phone), "+919876543210");
  }
  for (const phone of ["", "12345", "+15555555555", "91876543210", "abcd9876543210", "1234567890"]) assert.equal(normalizeReceiptPhone(phone), "");
  for (const amount of ["0.01", "5000", "100000.5", "999999999.99"]) assert.equal(validatePaymentReceipt({ ...form(), amount }).formattedAmount, receiptAmount(amount));
  assert.equal(receiptAmount("100000.5"), "1,00,000.50");
  assert.equal(receiptDate("2026-12-29"), "29/12/2026");
  assert.equal(receiptDate("2026-02-30"), "DD/MM/YYYY");
});

test("backend rejects missing, oversized, invalid and unsafe form values", () => {
  for (const field of ["customerName", "phone", "amount", "receiptNumber", "paymentDate", "requestId"]) {
    assert.throws(() => validatePaymentReceipt({ ...form(), [field]: "" }), error => error.status === 400 && Boolean(error.payload.errors[field]));
  }
  for (const amount of ["0", "-1", "NaN", "Infinity", "1.999", "5,000", "1e3", "1000000000"]) assert.throws(() => validatePaymentReceipt({ ...form(), amount }), PaymentReceiptError);
  for (const paymentDate of ["2026-02-30", "2025-02-29", "29/12/2026", "2026-12-29T00:00:00Z", "0000-01-01"]) assert.throws(() => validatePaymentReceipt({ ...form(), paymentDate }), PaymentReceiptError);
  assert.throws(() => validatePaymentReceipt({ ...form(), customerName: "x".repeat(121) }), PaymentReceiptError);
  assert.throws(() => validatePaymentReceipt({ ...form(), receiptNumber: "TEST\n001" }), PaymentReceiptError);
});

function setup({ provider = async () => new Response(JSON.stringify({ messages: [{ id: "wamid.receipt-test" }] })), finishFails = false } = {}) {
  const calls = [], rows = new Map();
  const deps = {
    requireAdmin: context => { if (!["admin", "super_admin"].includes(context.profile.role)) throw new PaymentReceiptError(403, "Administrator access required."); },
    requireStoreContext: context => { if (!context.profile.store_id) throw new PaymentReceiptError(403, "Open a store."); return context.profile.store_id; },
    getToken: () => "fake-test-token", hash: async value => createHash("sha256").update(value).digest("hex"),
    checkDb: error => { if (error) throw new PaymentReceiptError(503, "Database unavailable."); },
    fetch: async (url, options) => { calls.push({ url, options }); return provider(); },
    client: { rpc: async (name, args) => {
      if (name === "crm_claim_payment_receipt_test") {
        let entry = rows.get(args.p_id) || [...rows.values()].find(row => row.status !== "rejected" && row.store_id === args.p_store && row.phone_hash === args.p_phone_hash && row.receipt_number.toLowerCase() === args.p_receipt_number.toLowerCase());
        if (entry) return { data: { outcome: "replay", entry }, error: null };
        entry = { id: args.p_id, actor: args.p_actor, store_id: args.p_store, phone_hash: args.p_phone_hash, receipt_number: args.p_receipt_number, status: "pending" };
        rows.set(entry.id, entry);
        return { data: { outcome: "claimed", entry }, error: null };
      }
      assert.equal(name, "crm_finish_payment_receipt_test");
      if (finishFails) return { error: { message: "unavailable" } };
      Object.assign(rows.get(args.p_id), { status: args.p_status, meta_message_id: args.p_message_id, error_details: args.p_error });
      return { data: true, error: null };
    } },
  };
  return { deps, calls, rows, send: (body = form(), context = ctx) => sendPaymentReceiptTest(context, body, deps) };
}

test("receipt send is admin/store restricted and validated before provider contact", async () => {
  const app = setup();
  await assert.rejects(app.send(form(), { ...ctx, profile: { ...ctx.profile, role: "employee" } }), { status: 403 });
  await assert.rejects(app.send(form(), { ...ctx, profile: { role: "super_admin" } }), { status: 403 });
  await assert.rejects(app.send({ ...form(), amount: "-1" }), { status: 400 });
  app.deps.getToken = () => "";
  await assert.rejects(app.send(), { status: 503 });
  assert.equal(app.calls.length, 0);
  assert.equal(app.rows.size, 0);
});

test("accepted receipts log Meta ID, remain unconfirmed, and never send duplicates", async () => {
  const app = setup();
  const body = form();
  const result = await app.send(body);
  assert.equal(result.status, "accepted");
  assert.equal(result.deliveryStatus, "unconfirmed");
  assert.equal(result.messageId, "wamid.receipt-test");
  assert.equal(result.logSaved, true);
  assert.equal(app.calls[0].url, "https://graph.facebook.com/v27.0/1054100127779830/messages");
  assert.equal(app.calls[0].options.headers.Authorization, "Bearer fake-test-token");
  assert.equal(JSON.parse(app.calls[0].options.body).template.components[0].parameters[1].text, "5,000");
  assert.equal((await app.send(body)).duplicate, true);
  assert.equal((await app.send({ ...body, requestId: randomUUID() })).duplicate, true);
  assert.equal(app.calls.length, 1);
});

test("overlapping submissions reserve before sending and contact the provider once", async () => {
  let release;
  const app = setup({ provider: () => new Promise(resolve => { release = () => resolve(new Response(JSON.stringify({ messages: [{ id: "wamid.once" }] }))); }) });
  const body = form();
  const first = app.send(body);
  while (!release) await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(app.send({ ...body, requestId: randomUUID() }), { status: 409 });
  release();
  await first;
  assert.equal(app.calls.length, 1);
});

test("actual Meta errors are returned with useful codes and without the token", async () => {
  const app = setup({ provider: async () => new Response(JSON.stringify({ error: { message: "Template not found fake-test-token", code: 132001, error_subcode: 42, error_data: { details: "vestano_payment_receipt (en) is unavailable" }, fbtrace_id: "trace-123" } }), { status: 400 }) });
  const body = form();
  await assert.rejects(app.send(body), error => {
    assert.equal(error.status, 502);
    assert.equal(error.payload.metaError.code, 132001);
    assert.equal(error.payload.metaError.traceId, "trace-123");
    assert.match(error.payload.metaError.details, /vestano_payment_receipt/);
    assert.equal(error.message.includes("fake-test-token"), false);
    assert.equal(error.payload.status, "rejected");
    return true;
  });
  await assert.rejects(app.send(body), { status: 502 });
  assert.equal(app.calls.length, 1);
  await assert.rejects(app.send({ ...body, requestId: randomUUID() }), { status: 502 });
  assert.equal(app.calls.length, 2, "Only a deliberate new request after definite rejection may retry");
});

for (const [name, provider] of [
  ["network timeout", async () => { throw new Error("timeout"); }],
  ["invalid JSON", async () => new Response("bad JSON")],
  ["missing message ID", async () => new Response(JSON.stringify({ messages: [] }))],
  ["provider 500", async () => new Response(JSON.stringify({ error: { message: "Temporary provider failure", code: 2 } }), { status: 500 })],
]) test(`${name} remains reserved and is never automatically resent`, async () => {
  const app = setup({ provider });
  const body = form();
  await assert.rejects(app.send(body), error => error.status === 502 && error.payload.status === "unknown");
  await assert.rejects(app.send({ ...body, requestId: randomUUID() }), { status: 409 });
  assert.equal(app.calls.length, 1);
});

test("accepted messages remain accepted if activity finalization fails", async () => {
  const app = setup({ finishFails: true });
  const body = form();
  const result = await app.send(body);
  assert.equal(result.status, "accepted");
  assert.equal(result.messageId, "wamid.receipt-test");
  assert.equal(result.logSaved, false);
  await assert.rejects(app.send(body), { status: 409 });
  assert.equal(app.calls.length, 1);
});

test("database claims enforce service-only logs, payload binding, store isolation and safe retries", async () => {
  const db = new PGlite();
  try {
    await db.exec("create role anon; create role authenticated; create role service_role bypassrls;");
    await db.exec(migration);
    await db.exec("set role authenticated;");
    await assert.rejects(db.query("select public.crm_payment_receipt_test_ready()"), /permission denied/);
    await assert.rejects(db.query("select * from public.crm_payment_receipt_tests"), /permission denied/);
    await assert.rejects(db.query("select public.crm_claim_payment_receipt_test(null,null,null,null,null,null,null,null,null)"), /permission denied/);
    await db.exec("reset role; set role service_role;");
    const scalar = async (sql, args = []) => (await db.query(sql, args)).rows[0].value;
    const id = randomUUID(), other = randomUUID(), phoneHash = "a".repeat(64), payloadHash = "b".repeat(64);
    const claim = (request = id, targetStore = store, hash = payloadHash) => scalar("select public.crm_claim_payment_receipt_test($1,$2,$3,$4,$5,$6,$7,$8,$9) as value", [request, actor, targetStore, phoneHash, hash, "+91••••••3210", "TEST-001", "5000", "2026-12-29"]);
    const finish = (request, status, messageId = null) => scalar("select public.crm_finish_payment_receipt_test($1,$2,$3,$4,$5,$6) as value", [request, actor, store, status, messageId, null]);
    assert.equal(await scalar("select public.crm_payment_receipt_test_ready() as value"), true);
    assert.equal((await claim()).outcome, "claimed");
    assert.equal((await claim()).outcome, "replay");
    assert.equal((await claim(other)).entry.id, id);
    assert.equal((await claim(id, store, "c".repeat(64))).outcome, "conflict");
    assert.equal((await claim(other, store, "c".repeat(64))).outcome, "receipt_conflict");
    assert.equal((await claim(randomUUID(), "44444444-4444-4444-8444-444444444444")).outcome, "claimed");
    assert.equal(await finish(id, "rejected"), true);
    assert.equal((await claim()).entry.status, "rejected");
    assert.equal((await claim(other)).outcome, "claimed", "A new request can retry an explicit rejection");
    assert.equal(await finish(other, "accepted", "wamid.db-test"), true);
    assert.equal((await claim(randomUUID())).entry.meta_message_id, "wamid.db-test");
    assert.equal(await finish(other, "rejected"), false, "Final outcomes are immutable");
    assert.equal(await scalar("select count(*)::integer as value from public.crm_payment_receipt_tests"), 3);
  } finally { await db.close(); }
});
