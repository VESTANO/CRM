import { test, expect } from "@playwright/test";

const id = "00000000-0000-4000-8000-000000000001";
const storeId = "00000000-0000-4000-8000-000000000011";
const allFeatures = { dashboard: true, customers: true, sales: true, attendance: true, callbacks: true, reminders: true, reports: true, tasks: true };

async function fixture(page, { role = "admin", ready = true, rejection = false, delay = 0, uncertain = false } = {}) {
  const profile = { id, employee_id: "QAUSER", name: "WhatsApp QA", email: "qa@example.test", active: true, role, store_id: storeId };
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const session = { access_token: `${encode({ alg: "HS256" })}.${encode({ sub: id, role: "authenticated", exp: 4070908800 })}.local-only`, refresh_token: "local-only", token_type: "bearer", expires_at: 4070908800, user: { id, email: profile.email, aud: "authenticated", role: "authenticated", user_metadata: {} } };
  const writes = [];
  await page.addInitScript(session => localStorage.setItem("sb-127-auth-token", JSON.stringify(session)), session);
  // All provider/hosted traffic is blocked, even if frontend configuration changes.
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());
  await page.route("**/static/**", route => route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg"/>' }));
  await page.route("http://127.0.0.1:54321/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (request.method() !== "GET") writes.push({ path, body: request.postDataJSON() });
    let payload = { results: [] }, status = 200;
    if (path.includes("/rest/v1/profiles")) payload = [profile];
    else if (path.includes("/auth/v1/user")) payload = session.user;
    else if (path.includes("/auth/v1/")) payload = {};
    else if (path.endsWith("/store/features/")) payload = { features: allFeatures };
    else if (path.endsWith("/admin/stores/")) payload = { results: [{ id: storeId, name: "Test store" }] };
    else if (path.endsWith("/payment-receipt-test/status/") || path.endsWith("/otp-check/status/")) payload = { ready };
    else if (path.endsWith("/payment-receipt-test/send/")) {
      if (delay) await new Promise(resolve => setTimeout(resolve, delay));
      if (uncertain) { status = 502; payload = { detail: "Meta's response could not be confirmed. Check WhatsApp.", status: "unknown" }; }
      else if (rejection) { status = 502; payload = { detail: "Template name does not exist", status: "rejected", metaError: { code: 132001, details: "vestano_payment_receipt is unavailable in en", traceId: "trace-test" } }; }
      else payload = { status: "accepted", deliveryStatus: "unconfirmed", messageId: "wamid.browser-test", detail: "Meta accepted the receipt request. Delivery is not yet confirmed; check the recipient's WhatsApp.", logSaved: true };
    } else if (path.endsWith("/otp-check/send/")) payload = { challengeId: "otp-mock-challenge", expiresInSeconds: 300, resendAfterSeconds: 60 };
    else if (path.endsWith("/otp-check/verify/")) payload = { verified: true };
    else if (path.includes("/rest/v1/")) payload = [];
    return route.fulfill({ status, json: payload, headers });
  });
  return writes;
}

async function fillReceipt(page) {
  await page.getByLabel("Customer Name", { exact: true }).fill("Rahul");
  await page.getByLabel("Customer WhatsApp Number").fill("9876543210");
  await page.getByLabel("Payment Amount (₹)").fill("5000");
  await page.getByLabel("Receipt Number", { exact: true }).fill("TEST-001");
  await page.getByLabel("Payment Date", { exact: true }).fill("2026-12-29");
}

for (const width of [390, 1440]) test(`receipt form, preview, manual send and reset work at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  const writes = await fixture(page);
  await page.goto("/payment-receipt-test");
  await expect(page.getByRole("heading", { name: "Payment Receipt Test", exact: true })).toBeVisible();
  const today = await page.evaluate(() => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()));
  await expect(page.getByLabel("Payment Date", { exact: true })).toHaveValue(today);
  expect(writes.filter(row => row.path.endsWith("/payment-receipt-test/send/"))).toHaveLength(0);
  await fillReceipt(page);
  await expect(page.locator(".receipt-preview-bubble")).toHaveText("Dear Rahul,\n\nWe have successfully received your payment of ₹5,000.\n\nReceipt No: TEST-001\nPayment Date: 29/12/2026\n\nThank you for your payment.\n\nVestano Finance");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: `../tmp/whatsapp-tests/receipt-preview-${width}.png`, fullPage: true });
  await page.getByRole("button", { name: "Send Test Receipt", exact: true }).click();
  await expect(page.getByText("Accepted by Meta", { exact: true })).toBeVisible();
  await expect(page.getByText("Not confirmed", { exact: true })).toBeVisible();
  await expect(page.getByText("wamid.browser-test", { exact: true })).toBeVisible();
  const sends = writes.filter(row => row.path.endsWith("/payment-receipt-test/send/"));
  expect(sends).toHaveLength(1);
  expect(sends[0].body).toMatchObject({ customerName: "Rahul", phone: "+919876543210", amount: "5000", receiptNumber: "TEST-001", paymentDate: "2026-12-29" });
  expect(sends[0].body.requestId).toMatch(/^[a-f0-9-]{36}$/);
  await expect(page.getByRole("button", { name: "Send Test Receipt", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(page.getByLabel("Customer Name", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Payment Date", { exact: true })).toHaveValue(today);
  await expect(page.getByText("Accepted by Meta", { exact: true })).toHaveCount(0);
});

test("overlapping form submissions show loading and issue a single send", async ({ page }) => {
  const writes = await fixture(page, { delay: 500 });
  await page.goto("/payment-receipt-test");
  await fillReceipt(page);
  await page.getByRole("button", { name: "Send Test Receipt", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sending receipt…", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Reset", exact: true })).toBeDisabled();
  await page.locator("form").evaluate(form => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  await expect(page.getByText("Accepted by Meta", { exact: true })).toBeVisible();
  expect(writes.filter(row => row.path.endsWith("/payment-receipt-test/send/"))).toHaveLength(1);
});

test("invalid recipients are rejected before sending and provider diagnostics are shown", async ({ page }) => {
  const writes = await fixture(page, { rejection: true });
  await page.goto("/payment-receipt-test");
  await fillReceipt(page);
  await page.getByLabel("Customer WhatsApp Number").fill("12345");
  await page.getByRole("button", { name: "Send Test Receipt", exact: true }).click();
  await expect(page.getByText("Enter a valid 10-digit Indian mobile number or use +91.")).toBeVisible();
  expect(writes.filter(row => row.path.endsWith("/payment-receipt-test/send/"))).toHaveLength(0);
  await page.getByLabel("Customer WhatsApp Number").fill("9876543210");
  await page.getByRole("button", { name: "Send Test Receipt", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Template name does not exist");
  await expect(page.getByRole("alert")).toContainText("132001");
  await expect(page.getByRole("alert")).toContainText("trace-test");
});

test("an uncertain provider outcome cannot trigger another send", async ({ page }) => {
  const writes = await fixture(page, { uncertain: true });
  await page.goto("/payment-receipt-test");
  await fillReceipt(page);
  await page.getByRole("button", { name: "Send Test Receipt", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("No automatic resend");
  await expect(page.getByRole("button", { name: "Send Test Receipt", exact: true })).toBeDisabled();
  expect(writes.filter(row => row.path.endsWith("/payment-receipt-test/send/"))).toHaveLength(1);
});

test("sender readiness prevents sending until the backend is available", async ({ page }) => {
  const writes = await fixture(page, { ready: false });
  await page.goto("/payment-receipt-test");
  await fillReceipt(page);
  await expect(page.getByRole("button", { name: "Send Test Receipt", exact: true })).toBeDisabled();
  expect(writes.filter(row => row.path.endsWith("/payment-receipt-test/send/"))).toHaveLength(0);
});

test("a lost HTTP response stays unconfirmed even when the shared API interceptor wraps the error", async ({ page }) => {
  await fixture(page);
  await page.route("http://127.0.0.1:54321/functions/v1/crm-api/api/payment-receipt-test/send/", route => route.abort("failed"));
  await page.goto("/payment-receipt-test");
  await fillReceipt(page);
  await page.getByRole("button", { name: "Send Test Receipt", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("The request outcome could not be confirmed");
  await expect(page.getByRole("button", { name: "Send Test Receipt", exact: true })).toBeDisabled();
});

test("the existing OTP send and verify flow remains available beside receipt testing", async ({ page }) => {
  const writes = await fixture(page);
  await page.goto("/otp-check");
  await expect(page.getByRole("navigation", { name: "WhatsApp tests" }).getByRole("link", { name: "Payment Receipt Test", exact: true })).toBeVisible();
  await page.getByLabel("WhatsApp number", { exact: true }).fill("9876543210");
  await page.getByRole("button", { name: "Send OTP", exact: true }).click();
  await expect(page.getByText("Meta accepted the OTP request.", { exact: false })).toBeVisible();
  await page.getByLabel("Six-digit code").fill("123456");
  await page.getByRole("button", { name: "Verify OTP", exact: true }).click();
  await expect(page.getByText("OTP verified. This code cannot be used again.")).toBeVisible();
  expect(writes.filter(row => row.path.endsWith("/otp-check/send/"))).toHaveLength(1);
  expect(writes.filter(row => row.path.endsWith("/otp-check/verify/"))).toHaveLength(1);
  expect(writes.filter(row => row.path.endsWith("/payment-receipt-test/send/"))).toHaveLength(0);
});

test("non-admin users cannot open receipt testing", async ({ page }) => {
  const writes = await fixture(page, { role: "employee" });
  await page.goto("/payment-receipt-test");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("button", { name: "Send Test Receipt", exact: true })).toHaveCount(0);
  expect(writes.filter(row => row.path.endsWith("/payment-receipt-test/send/"))).toHaveLength(0);
});
