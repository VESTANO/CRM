# Purchase invoices and automatic WhatsApp delivery

The inspected Customer_CRM checkout and live public schema had sales visits, manual clients, imported customer lists and the WhatsApp tests, but no purchase form, purchase history or purchase/invoice tables. This implementation adds **Purchases** alongside Sales using the existing Sales store feature, authentication and administrator/employee scope. No existing financial, customer, OTP, payroll or sales-visit records are migrated or rewritten. Existing tax and accounting behavior remains unchanged.

## Billing and historical invoices

`/purchases/new` starts with one empty manual product row. Product names need no registration or catalogue. Rows can be added, edited or removed before submitting. Quantities support three decimal places; money supports two. Each line is rounded half up to the nearest paise, then summed using integer paise. Discounts cannot exceed the total, and payments cannot exceed the net amount. Full payments, partial payments and zero-payment credit purchases are supported.

The shared `purchase-invoice-domain.js` module drives both frontend previews and backend validation. PostgreSQL independently recalculates and validates all line totals and payment values inside the save transaction. Every item is saved in `crm_purchase_items`; the purchase also contains an immutable customer/product/payment snapshot for its invoice. Optional customer references reuse existing imported records or manual clients and are checked against the actor and store.

Invoice numbers are assigned at commit using a database sequence and a unique constraint, in the form `INV-YYYYMMDD-00000001`. The form clearly labels the number as assigned on submission. Invoice date defaults to the current Asia/Kolkata date. Viewing history, changing customer details elsewhere or editing sales visits never queues another invoice. Finalized invoice snapshots are not editable through this module; historical billing details remain intact.

The draft and its submission UUID are retained in tab session storage scoped to the user and store. Double-clicks, retries and refreshes reuse that ID. The database binds it to the authenticated owner, store and canonical payload hash. A changed payload cannot reuse an already committed ID. A lost response can be resolved with **Check submission** or **Retry same purchase**, without creating another purchase.

## Consent, automatic sending and resends

An existing store/phone consent record checks **Send invoice via WhatsApp** by default. New recipients require the user to affirm consent; that affirmation and its actor/time are recorded with the purchase. The send checkbox sits immediately above **Submit Purchase** and can be turned off. No message is sent while typing or previewing.

The purchase, every product row, consent evidence and invoice outbox entry commit in the same transaction. Only after commit does the Edge Function start background dispatch with `EdgeRuntime.waitUntil`. A durable minute-by-minute database job provides a backstop if the request or runtime ends. Message failure does not roll back or duplicate the purchase.

The worker loads the saved snapshot and current consent, claims the job with a database lock, and uses the existing `WHATSAPP_ACCESS_TOKEN`, CRM sender ID `1054100127779830` and Graph version `v27.0`. It sends the existing approved `vestano_purchase_invoice` template in `en`, with ten body parameters in the supplied order. Monetary parameters 5–9 omit the rupee symbol. The item summary includes every manually entered item as `N. Name × Quantity @ ₹Unit Price = ₹Total`, separated by ` | `; variable values contain no newlines or tabs.

The body-only template uses a 32,768-character transport budget, checked against the full rendered message and combined parameter text. No products are silently omitted or shortened. An oversized invoice preserves the complete purchase, displays a warning and is not sent. Meta's own rejection details are retained and shown if it rejects a request for another applicable limit. The approved template is never created or modified by this code.

The queue stores message IDs, safe provider errors and request outcomes. A returned Meta ID means **Accepted**, not **Delivered**. HTTP 429 rejections receive at most three attempts with bounded backoff. Timeouts, unreadable replies, provider server errors or interrupted workers remain unconfirmed; they are never automatically resent because Meta may already have accepted them.

**Resend WhatsApp Invoice** requires explicit confirmation, customer consent and a stable resend UUID. Only one active job is allowed per purchase, with a 60-second cooldown between separate requests. An earlier copy may already exist; the confirmation says so. Resends always use the original invoice snapshot. If consent was not previously recorded, an authorized user must affirm it before a resend can be queued.

## Delivery events and UVpro

The dedicated `crm-whatsapp-webhook` function accepts only signed Meta status events for WABA `932232156044724` and the existing CRM sender. POST bodies are bounded and verified against `X-Hub-Signature-256` using `WHATSAPP_APP_SECRET`. GET subscription verification uses `WHATSAPP_WEBHOOK_VERIFY_TOKEN`. These are webhook verification secrets; the already configured WhatsApp access token is reused for sending and never needs to be re-entered.

No UVpro code, webhook URL, subscription or app configuration is changed. Existing webhook configurations are not edited. If this dedicated CRM app does not already forward events, actual **Sent**, **Delivered**, **Read** and delivery-failure updates require its webhook to be connected separately to the new receiver with those server-side verification secrets. Until then, successful API responses correctly remain **Accepted**. The purchase status endpoint reports whether the receiver's verification secrets are present.

Events are matched to the Meta message ID and recipient. The worker includes the outbox UUID as Meta's opaque callback data so an event arriving before the send response can still be correlated. Events are deduplicated, and Delivered/Read states are never downgraded by late Sent, Failed or Accepted updates. Unmatched events and other senders are ignored.

## Database and worker deployment

Migration: `20261230055052_purchase_invoices.sql`. It adds five service-only tables, transaction/query/queue/status functions, a sequence and a private scheduled invoker. RLS is enabled, with no direct table or RPC access for `anon` or `authenticated`. Existing backend authorization and the store Sales feature govern purchase access; employees see their own purchases and store administrators see their store's purchases.

Deploy `crm-api` with the new `crm-purchases.ts` and `purchase-invoice-domain.js` dependencies while preserving the live function's existing code, JWT verification, OTP and receipt logic. The worker's internal route uses the existing reminder scheduler's authentication: a gateway-verified JWT and the server-only `REMINDER_DISPATCH_TOKEN`. A valid stored scheduler JWT remains usable when the current service key is refreshed.

The scheduler reuses existing Vault entries `crm_reminder_project_url`, `crm_reminder_service_key` and `crm_reminder_dispatch_token`. Those names and the pg_cron/pg_net/Vault extensions were verified in the live project without reading secret values. The private invoker does not make an HTTP request when there are no pending/processing invoice jobs. No WhatsApp token is placed in SQL, source files, frontend settings, cron command text or logs.

Deploy the dedicated `crm-whatsapp-webhook` function with JWT gateway verification disabled only for this signed Meta receiver; leave `crm-api` verification enabled. The receiver fails closed when its verification secrets are absent. Do not modify existing Meta or UVpro webhook configurations during deployment. A protected worker health request can verify the stored scheduler credentials without claiming jobs or sending messages.

## Verification

### Live deployment verified on 30 December 2026

The migration is applied and recorded on project `qdtgrddhpbwrutvojpes`. The additive `crm-api` update and dedicated `crm-whatsapp-webhook` receiver are deployed. Downloaded function archives match the staged source exactly; all seven pre-existing shared modules and the original OTP implementation are unchanged. JWT verification remains enabled on `crm-api`; only the signed Meta receiver uses its own signature authentication.

The existing Vault scheduler credentials successfully call the invoice worker in message-free health mode: HTTP 200, `configured: true`, `queueReady: true`. The cron job is active, all five new tables have RLS enabled, and authenticated browser users have no direct table access. Live purchase and outbox counts remain zero. The local live-data app opens purchase history and the ready purchase form; OTP Check and Payment Receipt Test still show their enabled send controls without any send being performed.

The deployed receiver currently returns HTTP 503, `CRM delivery tracking is not configured`, because the Meta app-signing secret is not present. Actual delivery tracking still requires server-side `WHATSAPP_APP_SECRET` and `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, plus the dedicated VESTANO CRM app's status-event subscription to `https://qdtgrddhpbwrutvojpes.supabase.co/functions/v1/crm-whatsapp-webhook`. No existing webhook or UVpro subscription was modified. Automatic invoice sending is ready using the already configured access token; successful sends remain Accepted until signed status events are connected.

Verification passed: 22 purchase/domain/database/webhook/worker-auth tests, three store-feature permission tests, 15 existing OTP/receipt tests, 11 purchase browser scenarios, nine existing WhatsApp-test browser scenarios, and the production build. All provider responses in automated tests were mocked; live checks used status, empty history, schema metadata, a message-free worker health request and a rejected unsigned webhook request.

The isolated tests cover manual single/multiple products, exact paise arithmetic and rounding, full/partial/credit payments, invalid discounts/overpayments, normalization, unique numbering, store/owner restrictions, immutable snapshots, atomic saves, idempotent retries, consent, background dispatch, Meta failures, bounded rate-limit retries, ambiguous outcomes, oversized invoices, manual resends, webhook signatures, replayed/out-of-order events and early delivery-event races. All Meta responses are mocked; fixture financial records exist only in isolated test databases.

Browser tests cover 390px and 1440px layouts, manual row editing/removal, live previews and totals, all payment scenarios, consent defaults, single submissions, refresh recovery, history, invoice views, failure reporting, confirmed resends and Sales feature restrictions. The existing OTP and receipt browser suites are also run. All external HTTP traffic is blocked in these browser tests.

Run from `frontend`:

```powershell
node --test src/purchases.test.mjs src/otpCheck.test.mjs src/paymentReceipt.test.mjs
npx.cmd playwright test --config playwright.purchases.config.mjs
npx.cmd playwright test --config playwright.whatsapp-tests.config.mjs
npm.cmd run build
```

A real local PostgreSQL smoke test applied the migration and verified purchase history/status, OTP status and receipt status routes return 200, empty purchase input returns 400, and purchase/outbox counts remain zero. Development and automated tests do not send live WhatsApp messages or create real financial transactions.

References: [Meta template parameters](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview), [Supabase scheduled functions](https://supabase.com/docs/guides/functions/schedule-functions).
