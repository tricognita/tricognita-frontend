import { defineConfig, devices } from "@playwright/test";
import { randomBytes } from "node:crypto";
import path from "node:path";

// Standalone Playwright config for browser tests that stub BFF routes via page.route
// against a local Next.js server (no Go API, Postgres, or staging dependency).
const PORT = Number(process.env.E2E_STANDALONE_PORT ?? 13491);
const BASE = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${PORT}`;
const SECRET = (process.env.SENTINEL_JIT_SECRET ??= randomBytes(32).toString("hex"));
const SESSION_SECRET = (process.env.SESSION_SECRET ??= randomBytes(32).toString("hex"));
const FE_ROOT = path.resolve(__dirname, "..");

export default defineConfig({
  testDir: "tests",
  testMatch: /64-rl2-429-recovery\.spec\.ts/,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: BASE,
    trace: "retain-on-failure",
    screenshot: "off",
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
  },
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: `npx next dev -p ${PORT} -H 127.0.0.1`,
        cwd: FE_ROOT,
        url: `${BASE}/login`,
        reuseExistingServer: false,
        timeout: 90_000,
        env: {
          ...process.env,
          SENTINEL_JIT_SECRET: SECRET,
          SESSION_SECRET,
          SENTINEL_API_URL: process.env.SENTINEL_API_URL ?? "http://127.0.0.1:19999",
          NEXT_PUBLIC_DATA_SOURCE: "api",
          NEXT_PUBLIC_DEMO_MODE: "false",
          REVOCATION_FAIL_CLOSED: "false",
          CSRF_DEV_ORIGINS: BASE,
        },
      },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
