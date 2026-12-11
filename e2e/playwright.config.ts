import { defineConfig, devices } from "@playwright/test";

// LOCAL acceptance suite. It must be pointed at a disposable stack (stack/up.sh)
// through E2E_BASE_URL / E2E_API_URL; it refuses the shared dev ports and anything non-loopback.
const base = process.env.E2E_BASE_URL;
if (!base) throw new Error("E2E_BASE_URL not set: run through ./run.sh (sources the stack env)");
const u = new URL(base);
if (!["127.0.0.1", "localhost"].includes(u.hostname)) throw new Error("E2E refuses non-loopback targets");
if (["13000", "18080"].includes(u.port)) throw new Error("E2E refuses the shared dev stack ports");

export default defineConfig({
  testDir: "tests",
  globalSetup: "./global-setup.ts",
  timeout: 90_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"], ["json", { outputFile: "test-results/results.json" }]],
  use: {
    baseURL: base,
    trace: "retain-on-failure",
    screenshot: "off",
    actionTimeout: 20_000,
    navigationTimeout: 60_000,
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
