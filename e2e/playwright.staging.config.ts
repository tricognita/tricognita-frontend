import { defineConfig, devices } from "@playwright/test";

// STAGING read-mostly checks. Only https://staging.tricognita.com is accepted; never production.
// Synthetic @example.invalid identities only, read from STG_QA_CREDS (a 0600 file outside git).
const base = process.env.E2E_BASE_URL;
if (base !== "https://staging.tricognita.com") throw new Error("staging config accepts only E2E_BASE_URL=https://staging.tricognita.com");
if (!process.env.STG_QA_CREDS) throw new Error("STG_QA_CREDS (path to the synthetic credentials file) not set");

export default defineConfig({
  testDir: "staging",
  timeout: 120_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: base, trace: "off", screenshot: "off", actionTimeout: 20_000, navigationTimeout: 60_000 },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
