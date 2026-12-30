# OTP Check setup

The admin-only **OTP Check** page sends and verifies a six-digit Meta WhatsApp OTP for the CRM. It uses the dedicated VESTANO CRM app and sender; it does not modify UVPRO or its webhook.

## Sender and template

- Meta Graph endpoint: `https://graph.facebook.com/v27.0/1054100127779830/messages`
- Sender: Vestano Finance (`+919249536159`)
- Approved authentication template: `vestano_otp`, language `en`, Copy Code button
- The same generated code is sent in the template body parameter and URL button parameter at index 0.

## Enter the token securely

The only required secret is `WHATSAPP_ACCESS_TOKEN`, containing the dedicated **CRM_TESTING** system user token. Enter it yourself in the **Customer_CRM Supabase project** under Edge Function secrets. Do not put it in a `VITE_` variable, source file, browser, or chat.

For an isolated local stack, `supabase functions serve crm-api --env-file supabase/functions/.env` loads `WHATSAPP_ACCESS_TOKEN` from the Git-ignored environment file. Restart the local function runtime after changing its secrets. The hosted CRM reads its existing Edge Function secret.

Apply `supabase/migrations/202612290001_otp_check_cooldown.sql` to the corresponding database and deploy the updated `crm-api` Edge Function. The frontend readiness check keeps **Send OTP** disabled until the backend and secret are available. The local website labeled **LIVE DATA** connects to the hosted Supabase project, so local files alone cannot change its backend.

## Testing behavior

An admin selects a store, opens **OTP Check** after **Reports**, and enters a consenting WhatsApp number. India `+91` is prefilled. The server generates the code and stores only keyed hashes of the code and phone number. A message acknowledgement means Meta accepted the request; the user must enter the received code to confirm delivery.

The code expires five minutes after Meta accepts the request, can be verified once, and allows three attempts. Resending has a 60-second cooldown per admin and recipient; each admin can make at most ten test requests in a rolling day. Failed provider requests retain the cooldown and cannot be verified. No OTP is sent until someone clicks **Send OTP** on the page.
