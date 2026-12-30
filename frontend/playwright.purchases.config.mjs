import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e", testMatch: "purchases.spec.mjs", workers: 1, retries: 0, timeout: 30000,
  reporter: "list", outputDir: "../tmp/purchases/browser",
  use: { baseURL: "http://127.0.0.1:5221", browserName: "chromium", channel: "msedge", screenshot: "only-on-failure" },
  webServer: {
    command: "npm run dev -- --host 127.0.0.1 --port 5221 --strictPort", url: "http://127.0.0.1:5221", reuseExistingServer: false,
    env: { VITE_CRM_SUPABASE_URL: "http://127.0.0.1:54321", VITE_CRM_SUPABASE_PUBLISHABLE_KEY: "local-test-key", VITE_CRM_LIVE_DATA: "false" },
  },
});
