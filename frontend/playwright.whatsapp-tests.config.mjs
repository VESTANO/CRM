import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e", testMatch: "whatsapp-tests.spec.mjs", workers: 1, retries: 0, timeout: 30000,
  reporter: "list", outputDir: "../tmp/whatsapp-tests/browser",
  use: { baseURL: "http://127.0.0.1:5211", browserName: "chromium", channel: "msedge", screenshot: "only-on-failure" },
  webServer: {
    command: "npm run dev -- --host 127.0.0.1 --port 5211 --strictPort",
    url: "http://127.0.0.1:5211", reuseExistingServer: false,
    env: { VITE_CRM_SUPABASE_URL: "http://127.0.0.1:54321", VITE_CRM_SUPABASE_PUBLISHABLE_KEY: "local-test-key", VITE_CRM_LIVE_DATA: "false" },
  },
});
