import { test, expect } from "@playwright/test";
import { validatePurchase } from "../../supabase/functions/_shared/purchase-invoice-domain.js";

const userId = "00000000-0000-4000-8000-000000000001", storeId = "00000000-0000-4000-8000-000000000011";
const features = { dashboard: true, customers: true, sales: true, attendance: true, callbacks: true, reminders: true, reports: true, tasks: true };
async function fixture(page, { existingConsent = false, failure = false, lostResponse = false, delay = 0, salesEnabled = true } = {}) {
  const profile = { id: userId, employee_id: "PURCHASEQA", name: "Purchase QA", email: "qa@example.test", active: true, role: "admin", store_id: storeId };
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const session = { access_token: `${encode({ alg: "HS256" })}.${encode({ sub: userId, role: "authenticated", exp: 4070908800 })}.local-only`, refresh_token: "local-only", token_type: "bearer", expires_at: 4070908800, user: { id: userId, email: profile.email, aud: "authenticated", role: "authenticated", user_metadata: {} } };
  const records = new Map(), writes = [], resendKeys = new Set();
  await page.addInitScript(session => localStorage.setItem("sb-127-auth-token", JSON.stringify(session)), session);
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());
  await page.route("**/static/**", route => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg"/>' }));
  await page.route("http://127.0.0.1:54321/**", async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    let payload = { results: [] }, status = 200;
    if (path.includes("/rest/v1/profiles")) payload = [profile];
    else if (path.includes("/auth/v1/user")) payload = session.user;
    else if (path.includes("/auth/v1/")) payload = {};
    else if (path.endsWith("/store/features/")) payload = { features: { ...features, sales: salesEnabled } };
    else if (path.endsWith("/admin/stores/")) payload = { results: [{ id: storeId, name: "QA Store" }] };
    else if (path.endsWith("/purchases/status/")) payload = { ready: true, whatsappConfigured: true, backgroundConfigured: true, deliveryTrackingConfigured: false };
    else if (path.endsWith("/purchases/consent/")) payload = { consented: existingConsent };
    else if (path.endsWith("/purchases/") && request.method() === "POST") {
      const body = request.postDataJSON(); writes.push({ path, body });
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      try {
        const values = validatePurchase(body);
        const old = records.get(body.requestId);
        payload = old || { ...values, id: values.requestId, invoiceNumber: `INV-20261230-${String(records.size + 1).padStart(8, "0")}`, paymentStatus: values.paymentStatus, currentConsent: values.consentConfirmed, createdAt: new Date().toISOString(), whatsapp: values.sendWhatsapp ? { status: failure ? "failed" : "accepted", jobId: "mock-job", messageId: failure ? null : "wamid.purchase-mock", error: failure ? { message: "Meta template could not be sent", code: 132001 } : null } : { status: "not_sent" }, deliveryAttempts: [] };
        records.set(payload.id, payload);
        status = old ? 200 : 201;
        if (lostResponse && writes.length === 1) return route.abort("failed");
      } catch (error) { status = 400; payload = { detail: error.message, errors: error.errors }; }
    } else if (path.endsWith("/purchases/") && request.method() === "GET") payload = { results: [...records.values()], total: records.size, page: 1, pageSize: 20 };
    else if (/\/purchases\/[a-f0-9-]+\/resend\/$/.test(path)) {
      const body = request.postDataJSON(); writes.push({ path, body });
      const id = path.split("/").at(-3), saved = records.get(id);
      if (!body.confirmed) { status = 400; payload = { detail: "Confirmation required" }; }
      else {
        if (!resendKeys.has(body.requestId)) { resendKeys.add(body.requestId); saved.whatsapp = { status: "pending", jobId: "mock-resend" }; saved.currentConsent ||= body.consentConfirmed; saved.deliveryAttempts.push({ id: body.requestId, status: "pending" }); }
        payload = saved;
      }
    } else if (/\/purchases\/(by-request\/)?[a-f0-9-]+\/$/.test(path)) {
      const id = path.split("/").at(-2);
      payload = records.get(id);
      if (!payload) { status = 404; payload = { detail: "Purchase not found." }; }
    } else if (path.includes("/rest/v1/")) payload = [];
    return route.fulfill({ status, json: payload, headers });
  });
  return { records, writes, resendKeys };
}
async function fillCustomer(page) {
  await page.getByLabel("Customer Name", { exact: true }).fill("QA Billing Customer");
  await page.getByLabel("Customer WhatsApp Number", { exact: true }).fill("9876543210");
}
async function fillProduct(page, number, name, quantity, price) {
  await page.getByLabel(`Product ${number} name`, { exact: true }).fill(name);
  await page.getByLabel(`Product ${number} quantity`, { exact: true }).fill(quantity);
  await page.getByLabel(`Product ${number} unit price`, { exact: true }).fill(price);
}

for (const width of [390, 1440]) test(`manual multiple-product purchase, preview, history and invoice at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  const app = await fixture(page);
  await page.goto("/purchases/new");
  await expect(page.getByRole("heading", { name: "New purchase", exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "Product 1", exact: true })).toBeVisible();
  await expect(page.getByLabel("Product 1 name", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Send invoice via WhatsApp", { exact: true })).not.toBeChecked();
  await fillCustomer(page);
  await fillProduct(page, 1, "Hand entered product one", "2", "250");
  await page.getByRole("button", { name: "+ Add Product", exact: true }).click();
  await fillProduct(page, 2, "Hand entered product two", "1", "350");
  await page.getByRole("button", { name: "+ Add Product", exact: true }).click();
  await fillProduct(page, 3, "Hand entered product three", "3", "150");
  await page.getByLabel("Discount Amount (₹)", { exact: true }).fill("100");
  await page.getByLabel("Amount Paid (₹)", { exact: true }).fill("500");
  await page.getByLabel("Payment Mode", { exact: true }).selectOption("UPI");
  await expect(page.getByLabel("Net Amount", { exact: true })).toHaveText("₹1,200.00");
  await expect(page.getByLabel("Balance Due", { exact: true })).toHaveText("₹700.00");
  await expect(page.locator(".purchase-preview-message")).toContainText("1. Hand entered product one × 2 @ ₹250 = ₹500 | 2. Hand entered product two × 1 @ ₹350 = ₹350 | 3. Hand entered product three × 3 @ ₹150 = ₹450");
  await expect(page.getByRole("combobox")).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `../tmp/purchases/purchase-form-${width}.png`, fullPage: true });
  await page.getByLabel("Customer has consented to WhatsApp invoices", { exact: true }).check();
  await expect(page.getByLabel("Send invoice via WhatsApp", { exact: true })).toBeChecked();
  await page.getByRole("button", { name: "Submit Purchase", exact: true }).click();
  await expect(page.getByRole("heading", { name: "INV-20261230-00000001", exact: true })).toBeVisible();
  await expect(page.getByText("Purchase saved successfully.", { exact: false })).toBeVisible();
  await expect(page.getByText("Partially Paid", { exact: true })).toBeVisible();
  expect(app.writes).toHaveLength(1);
  expect(app.writes[0].body.items.map(row => row.name)).toEqual(["Hand entered product one", "Hand entered product two", "Hand entered product three"]);
  await expect(page.getByRole("table").getByRole("row")).toHaveCount(4);
  await expect(page.getByText("Accepted", { exact: true })).toBeVisible();
  await expect(page.getByText("Delivered", { exact: true })).toHaveCount(0);
  await page.getByRole("navigation", { name: "breadcrumb" }).getByRole("link", { name: "Purchases", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Purchase history", exact: true })).toBeVisible();
  await expect(page.getByText("QA Billing Customer", { exact: true })).toBeVisible();
  await page.getByText("Purchased Products · 3 items", { exact: true }).click();
  await expect(page.getByText("Hand entered product three × 3 @ ₹150 = ₹450", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "View Invoice", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Resend WhatsApp Invoice", exact: true })).toBeVisible();
});

test("product rows can be edited and removed without a catalogue", async ({ page }) => {
  await fixture(page);
  await page.goto("/purchases/new");
  await fillProduct(page, 1, "Custom product", "2", "12.50");
  await expect(page.getByLabel("Product 1 total", { exact: true })).toHaveText("₹25.00");
  await page.getByRole("button", { name: "+ Add Product", exact: true }).click();
  await fillProduct(page, 2, "Another custom product", "3", "10");
  await expect(page.getByLabel("Total Amount", { exact: true })).toHaveText("₹55.00");
  await page.getByRole("button", { name: "Remove product 1", exact: true }).click();
  await expect(page.getByLabel("Product 1 name", { exact: true })).toHaveValue("Another custom product");
  await expect(page.getByLabel("Total Amount", { exact: true })).toHaveText("₹30.00");
  await expect(page.getByRole("button", { name: "Remove product 1", exact: true })).toBeDisabled();
});

for (const [mode, paid, expected] of [["Cash", "500", "Paid"], ["UPI", "125", "Partially Paid"], ["Credit", "0", "Unpaid"]]) test(`${mode} purchase supports ${expected.toLowerCase()} billing`, async ({ page }) => {
  const app = await fixture(page, { existingConsent: true });
  await page.goto("/purchases/new");
  await fillCustomer(page); await fillProduct(page, 1, "Single manual product", "2", "250");
  await page.getByLabel("Amount Paid (₹)", { exact: true }).fill(paid);
  await page.getByLabel("Payment Mode", { exact: true }).selectOption(mode);
  await expect(page.getByLabel("Send invoice via WhatsApp", { exact: true })).toBeChecked();
  await page.getByRole("button", { name: "Submit Purchase", exact: true }).click();
  await expect(page.getByText(expected, { exact: true })).toBeVisible();
  expect([...app.records.values()][0].paymentStatus).toBe(expected);
});

test("excessive discounts and overpayments do not create purchases", async ({ page }) => {
  const app = await fixture(page);
  await page.goto("/purchases/new"); await fillCustomer(page); await fillProduct(page, 1, "Custom product", "1", "100");
  await page.getByLabel("Discount Amount (₹)", { exact: true }).fill("101");
  await page.getByRole("button", { name: "Submit Purchase", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Discount cannot exceed" }).first()).toBeVisible();
  await page.getByLabel("Discount Amount (₹)", { exact: true }).fill("0");
  await page.getByLabel("Amount Paid (₹)", { exact: true }).fill("101");
  await page.getByRole("button", { name: "Submit Purchase", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Amount paid cannot exceed" }).first()).toBeVisible();
  expect(app.records.size).toBe(0);
});

test("an overlapping submit creates one purchase and an opted-out customer receives no invoice", async ({ page }) => {
  const app = await fixture(page, { delay: 500 });
  await page.goto("/purchases/new"); await fillCustomer(page); await fillProduct(page, 1, "Manual item", "1", "10");
  await page.getByRole("button", { name: "Submit Purchase", exact: true }).click();
  await expect(page.getByRole("button", { name: "Saving purchase…", exact: true })).toBeDisabled();
  await page.locator("form").evaluate(form => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  await expect(page.getByText("Not Sent", { exact: true })).toBeVisible();
  expect(app.writes).toHaveLength(1); expect(app.records.size).toBe(1);
});

test("a lost purchase response survives refresh and resolves without creating another invoice", async ({ page }) => {
  const app = await fixture(page, { lostResponse: true });
  await page.goto("/purchases/new"); await fillCustomer(page); await fillProduct(page, 1, "Preserved manual item", "1", "25");
  await page.getByRole("button", { name: "Submit Purchase", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("outcome is unconfirmed");
  await page.reload();
  await expect(page.getByLabel("Product 1 name", { exact: true })).toHaveValue("Preserved manual item");
  await expect(page.getByRole("button", { name: "Submit Purchase", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Check submission", exact: true }).click();
  await expect(page.getByRole("heading", { name: "INV-20261230-00000001", exact: true })).toBeVisible();
  expect(app.writes).toHaveLength(1); expect(app.records.size).toBe(1);
});

test("a WhatsApp failure leaves the invoice saved and resending needs explicit confirmation", async ({ page }) => {
  const app = await fixture(page, { existingConsent: true, failure: true });
  await page.goto("/purchases/new"); await fillCustomer(page); await fillProduct(page, 1, "Custom item", "1", "500");
  await expect(page.getByLabel("Send invoice via WhatsApp", { exact: true })).toBeChecked();
  await page.getByRole("button", { name: "Submit Purchase", exact: true }).click();
  await expect(page.getByRole("heading", { name: "INV-20261230-00000001", exact: true })).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("132001");
  await page.getByRole("button", { name: "Resend WhatsApp Invoice", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Resend WhatsApp invoice?", exact: true });
  await expect(dialog).toBeVisible();
  expect(app.resendKeys.size).toBe(0);
  await dialog.getByRole("button", { name: "Confirm resend", exact: true }).click();
  await expect(page.getByText("The saved invoice was queued", { exact: false })).toBeVisible();
  expect(app.resendKeys.size).toBe(1); expect(app.records.size).toBe(1);
  expect(app.writes.at(-1).body.confirmed).toBe(true);
});

test("purchase routes follow the existing store Sales permission", async ({ page }) => {
  const app = await fixture(page, { salesEnabled: false });
  await page.goto("/purchases/new");
  await expect(page.getByText("This feature is not enabled for your store.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Submit Purchase", exact: true })).toHaveCount(0);
  expect(app.records.size).toBe(0);
});
