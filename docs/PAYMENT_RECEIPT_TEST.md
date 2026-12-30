# WhatsApp Payment Receipt Test

Open `/payment-receipt-test` from the administrator sidebar or the navigation beside **OTP Check**. Enter the customer's name, a consenting recipient's Indian mobile number, amount, receipt number and payment date. The date starts on today's date in Asia/Kolkata. The preview updates as the form changes. Sending is manual only.

## Existing CRM integration

The new endpoints are part of the existing `crm-api` Supabase Edge Function:

- `GET /api/payment-receipt-test/status/` verifies backend readiness without sending.
- `POST /api/payment-receipt-test/send/` validates and sends the receipt after administrator and store authorization.

The backend reads the existing `WHATSAPP_ACCESS_TOKEN` Edge Function secret and imports the existing CRM sender ID and API version from `crm-otp-template.ts`. No new credentials or frontend secrets are required. The approved template is `vestano_payment_receipt`, language `en`, category UTILITY, on sender `+919249536159` (phone number ID `1054100127779830`, WABA `932232156044724`). The WABA ID is informational; the messages endpoint uses the existing phone number ID.

Body parameters are sent in this exact order: customer name; amount formatted with Indian digit grouping without a rupee symbol; receipt number; date formatted as DD/MM/YYYY. The preview includes the rupee symbol from the template text. Ten-digit Indian mobile numbers, numbers with `91`/`+91`/`0091`, and local numbers prefixed with `0` normalize to `+91`; the Graph API recipient omits `+`.

The existing OTP send/verify functions, OTP template, cooldown tables, UVpro integration and all webhook configurations are unchanged. OTP Check only gains navigation to the new test page.

## Duplicate protection and activity

Migration `20261230045812_payment_receipt_tests.sql` adds a service-only test activity table and three service-only functions. There was no general WhatsApp activity log in the existing schema; the payroll audit log is restricted to accounting entities, so it is not used for these tests. The new log records the administrator, store, masked recipient, keyed recipient/payload hashes, receipt number, amount/date, request outcome, safe provider errors and the returned Meta message ID. Customer names and full recipient numbers are not stored in this log.

The frontend uses a synchronous submission lock and a UUID request ID. The database atomically claims requests before provider contact and reserves the store/recipient/receipt-number combination. Repeated requests replay an accepted outcome without another send. Reusing an ID or receipt number for different details returns a conflict. A definite rejection can be retried with a new request ID on another manual click; pending and ambiguous outcomes remain reserved. Network failures, unreadable replies, missing message IDs and provider server errors never trigger automatic retries. A logging failure after Meta acceptance is shown as accepted with a warning and the message ID.

The new log is unrelated to payments, invoices, sales, payroll or accounting records. Its RLS is enabled; `anon` and `authenticated` have neither table access nor function execution privileges. Authorization uses the existing server-side administrator/store checks, not browser-supplied roles.

An accepted response is **not confirmed delivery**. The UI shows the returned WhatsApp message ID and asks the administrator to confirm receipt on WhatsApp. No delivery polling or webhook changes are introduced. Meta's error message, details, code/subcode and trace ID are surfaced, with the access token redacted if it appears in provider diagnostics. [Meta's error handling documentation](https://developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes) describes the code/details fields.

## Live backend deployment

The local frontend uses the hosted Customer_CRM project `qdtgrddhpbwrutvojpes`. The receipt schema and backend were deployed on 30 December 2026. Both receipt and OTP readiness checks now pass in the signed-in live CRM, and **Send Test Receipt** is enabled inside the selected store. Editing local files alone does not update the hosted backend.

Before deploying, retrieve and back up the current hosted `crm-api` source and compare the existing OTP code with this working tree. Preserve any other changes already deployed. Apply **only** the new receipt migration to that project; deploy `crm-api` with the new relative dependency `_shared/crm-payment-receipt.ts` and all its existing dependencies. Retain the deployed JWT verification setting and existing secrets. Do not reset the database, apply unrelated pending migrations, set new WhatsApp credentials, or deploy any other function. The new migration is additive and does not modify any OTP table or function.

Deployment used the authorized, signed-in Supabase dashboard. The downloaded live function was backed up before editing, then only the receipt import, routes and error handling were added to that exact live entrypoint. All six existing relative dependencies were preserved byte for byte after line-ending normalization, including the OTP template. The published receipt module matches the tested local source. JWT verification remains enabled, and the existing WhatsApp token and webhook configurations were not changed.

The new migration was applied and recorded in `supabase_migrations.schema_migrations` in one transaction. Live privilege checks confirmed RLS on the test log, no table access for `anon` or `authenticated`, and service-only execution of all three new database functions. The post-deployment log contained zero messages.

Before/after function ZIP backups and extracted sources are stored in `tmp/receipt-live-backup/20261230-before-deploy` and `tmp/receipt-live-backup/20261230-after-deploy`. The staged entrypoint and deployment verification record are in `tmp/receipt-live-deploy`. The published entrypoint SHA-256 is `94f11cf103762a3732c0c0596590126804ee1d9a5b3eaab02a085ccb9fb081a6`.

## Verification

Run from `frontend`:

```powershell
node --test src/otpCheck.test.mjs src/paymentReceipt.test.mjs src/services/login-compatibility.test.mjs
npx.cmd playwright test --config playwright.whatsapp-tests.config.mjs
npm.cmd run build
```

The receipt backend tests inject a fake provider and use an isolated PGlite database for migration and claim behavior. Browser tests run a separate local frontend, mock its database/API and block all external HTTP traffic. They exercise desktop/mobile previews, manual sends, duplicate submission locking, uncertain outcomes, actual-style Meta diagnostics, readiness, non-admin access, reset, and the existing OTP send/verify workflow. No automated test sends a WhatsApp message.

An additional smoke test applied the schema to the existing isolated local PostgreSQL stack, confirmed receipt/OTP status routes return 200 and empty receipt input returns 400 before provider contact, and verified the new log remains empty. Local privilege queries confirmed service-only execution and RLS. Existing CRM security, store isolation, store creation, store feature and resilience tests also passed.

Verification completed on 30 December 2026: 44 unit/database tests, nine isolated browser tests and the production build passed. Desktop and mobile previews were visually inspected; the new icons use the CRM's existing SVG fallback. The receipt migration is recorded as applied in both the isolated local and hosted migration histories. After deployment, both live test pages were opened to trigger fresh readiness checks; **Send OTP** and **Send Test Receipt** were confirmed enabled. No real WhatsApp messages were sent.

The administrator can now open **Payment Receipt Test** inside their store, enter their own test details and explicitly click **Send Test Receipt** for the manual delivery check. Sending was not performed during development or deployment; delivery must still be checked by the recipient.
