import { createClient } from "npm:@supabase/supabase-js@2";
import { handlePurchaseInvoiceWebhook } from "../_shared/purchase-invoice-webhook.ts";

const client = createClient(Deno.env.get("SUPABASE_URL") || "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "", { auth: { persistSession: false, autoRefreshToken: false } });
Deno.serve((request: Request) => handlePurchaseInvoiceWebhook(request, {
  client, getAppSecret: () => Deno.env.get("WHATSAPP_APP_SECRET") || "",
  getVerifyToken: () => Deno.env.get("WHATSAPP_WEBHOOK_VERIFY_TOKEN") || "",
  getToken: () => Deno.env.get("WHATSAPP_ACCESS_TOKEN") || "",
}));
