import { test, expect, type Browser, type BrowserContext, type Page, type Route } from "@playwright/test";
import { createHmac, randomBytes } from "node:crypto";
import { signedIn } from "../support/browser";

/**
 * Packet D-01: RL-2 client-side 429 recovery & K2 write non-retry regression suite.
 *
 * Exercises the real bundled browser code (`retry-gate.ts`, `client.ts`, `controls.ts`,
 * `hooks.ts`, `AppShell.tsx`) against local Next.js with `page.route` BFF stubs.
 */

const b64 = (x: Buffer | string) => (typeof x === "string" ? Buffer.from(x) : x).toString("base64url");

function mintSessionCookie(secret: string): string {
  const now = Math.floor(Date.now() / 1000);
  const payload = b64(
    JSON.stringify({
      email: "rl2@acme.e2e.test",
      role: "ADMIN",
      tenantId: "tenant-e2e-rl2",
      exp: now + 900,
      iat: now,
      sat: now,
      jti: randomBytes(16).toString("hex"),
      uat: "none",
      mfa: true,
    }),
  );
  const sig = b64(createHmac("sha256", secret).update(payload).digest());
  return `${payload}.${sig}`;
}

const ISO = new Date(Date.now() - 60_000).toISOString();
const ISO_NEXT = new Date(Date.now() + 86_400_000).toISOString();

const CONTROL_FIXTURE = {
  id: "TC-DATA-02",
  name: "No storage bucket is public",
  description: "No bucket may allow public read or write access.",
  whyItMatters: "Prevent public exposure.",
  domain: "STORAGE",
  expectedState: "Block Public Access enabled",
  severity: "CRITICAL",
  provider: "AWS",
  frameworkRefs: [],
  status: "FAIL",
  resourcesInScope: 1,
  resourcesFailing: 1,
  lastVerifiedAt: ISO,
  nextVerificationAt: ISO_NEXT,
  verification: "VERIFIED",
  remediationAvailable: false,
  evidenceRefs: [],
};

const RESULTS_FIXTURE = {
  results: [
    {
      id: "res-1",
      controlId: "TC-DATA-02",
      resourceId: "r-1",
      runId: "run-1",
      status: "FAIL",
      checkedAt: ISO,
    },
  ],
  resources: [
    {
      id: "r-1",
      label: "customer-exports",
      type: "s3_bucket",
      service: "S3",
      provider: "AWS",
      accountId: "acct-1",
      regionLabel: "ap-south-1",
      identifierMasked: "exports",
    },
  ],
};

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => ({
  status,
  contentType: "application/json",
  headers,
  body: JSON.stringify(body),
});

async function openSignedInPage(
  browser: Browser,
  baseURL: string | undefined,
): Promise<{ ctx: BrowserContext; page: Page }> {
  const secret = process.env.SENTINEL_JIT_SECRET;
  if (secret && baseURL) {
    const ctx = await browser.newContext();
    await ctx.addCookies([
      {
        name: "trico_session",
        value: mintSessionCookie(secret),
        url: baseURL,
      },
    ]);
    return { ctx, page: await ctx.newPage() };
  }
  const { ctx, page } = await signedIn(browser, "adminA");
  return { ctx, page };
}

async function stubBaseDashboardApis(page: Page, overrides: Record<string, (route: Route) => Promise<void> | void> = {}) {
  const defaults: Record<string, unknown> = {
    "/api/auth/me": {
      authenticated: true,
      email: "rl2@acme.e2e.test",
      role: "ADMIN",
      tenantId: "tenant-e2e-rl2",
      exp: Math.floor(Date.now() / 1000) + 900,
      plan: "enterprise",
      mfaEnabled: true,
      modules: [
        "controls",
        "findings",
        "remediation",
        "evidence",
        "reports",
        "cloud_accounts",
        "audit_trail",
        "users",
        "api_keys",
      ],
    },
    "/api/controls": { controls: [CONTROL_FIXTURE] },
    "/api/controls/TC-DATA-02/results": RESULTS_FIXTURE,
    "/api/controls/TC-DATA-02/history": { results: RESULTS_FIXTURE.results, resources: [] },
    "/api/verification-runs": {
      runs: [
        {
          id: "run-1",
          trigger: "SCHEDULED",
          state: "VERIFIED",
          startedAt: ISO,
          finishedAt: ISO,
          counts: { evaluated: 1, passed: 0, failed: 1, notAssessed: 0 },
        },
      ],
    },
    "/api/drift": { events: [] },
    "/api/remediation": { remediations: [] },
    "/api/remediation/actions": { actions: [] },
    "/api/remediation/manual": { remediations: [] },
    "/api/cloud-accounts": {
      accounts: [
        {
          id: "acct-1",
          alias: "prod-aws",
          provider: "AWS",
          accountIdMasked: "•••• 1234",
          connection: "CONNECTED",
          lastVerifiedAt: ISO,
        },
      ],
    },
    "/api/reports": {
      reports: [
        {
          id: "rep-1",
          kind: "MONTHLY_ASSURANCE",
          periodStart: "2026-11-01T00:00:00Z",
          periodEnd: "2026-11-30T23:59:59Z",
          state: "READY",
          generatedAt: ISO,
          downloadUrl: "/api/reports/rep-1/download?format=csv",
          formats: ["CSV"],
          summary: { controlsVerified: 1, controlsFailing: 1, driftEvents: 0, remediations: 0 },
        },
      ],
    },
    "/api/evidence": { evidence: [] },
    "/api/findings/controls": { findings: [] },
  };

  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const pathname = new URL(req.url()).pathname;

    if (overrides[pathname]) {
      await overrides[pathname](route);
      return;
    }

    if (pathname === "/api/auth/logout") {
      await route.continue();
      return;
    }

    if (pathname in defaults) {
      await route.fulfill(json(200, defaults[pathname]));
      return;
    }

    await route.fulfill(json(404, { error: "not_found" }));
  });
}

test.describe("RL-2 client-side 429 recovery", () => {
  test("a) 429 + Retry-After: 1 then 200 triggers automatic retry (~1s) and renders data", async ({ browser, baseURL }) => {
    const { ctx, page } = await openSignedInPage(browser, baseURL);
    try {
      const timestamps: number[] = [];
      let attempts = 0;

      await stubBaseDashboardApis(page, {
        "/api/controls": async (route) => {
          attempts++;
          timestamps.push(Date.now());
          if (attempts === 1) {
            await route.fulfill(json(429, { error: "rate_limited" }, { "Retry-After": "1" }));
            return;
          }
          await route.fulfill(json(200, { controls: [CONTROL_FIXTURE] }));
        },
      });

      await page.goto("/dashboard/overview");

      await expect(page.getByText("No storage bucket is public")).toBeVisible();
      await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);

      expect(attempts).toBe(2);
      const elapsed = timestamps[1] - timestamps[0];
      expect(elapsed).toBeGreaterThanOrEqual(800);
      expect(elapsed).toBeLessThan(5000);
    } finally {
      await ctx.close();
    }
  });

  test("b) repeated 429s cap at <=3 retries and surface Try again", async ({ browser, baseURL }) => {
    const { ctx, page } = await openSignedInPage(browser, baseURL);
    try {
      let attempts = 0;

      await stubBaseDashboardApis(page, {
        "/api/controls": async (route) => {
          attempts++;
          await route.fulfill(json(429, { error: "rate_limited" }, { "Retry-After": "1" }));
        },
      });

      await page.goto("/dashboard/overview");

      await expect(page.getByRole("button", { name: "Try again" }).first()).toBeVisible();
      // Wait beyond another Retry-After: 1 window to ensure retries stay bounded.
      await page.waitForTimeout(1600);

      expect(attempts).toBe(4); // 1 initial attempt + 3 retries
      await expect(page.getByText("We could not load this").first()).toBeVisible();
    } finally {
      await ctx.close();
    }
  });

  test("c) logout aborts pending retries (0 requests after)", async ({ browser, baseURL }) => {
    const { ctx, page } = await openSignedInPage(browser, baseURL);
    try {
      let attemptsBeforeLogout = 0;
      let dataRequestsAfterLogout = 0;
      let loggedOutAt: number | null = null;

      await stubBaseDashboardApis(page, {
        "/api/controls": async (route) => {
          if (loggedOutAt !== null) {
            dataRequestsAfterLogout++;
          } else {
            attemptsBeforeLogout++;
          }
          await route.fulfill(json(429, { error: "rate_limited" }, { "Retry-After": "3" }));
        },
        "/api/auth/logout": async (route) => {
          loggedOutAt = Date.now();
          await route.continue();
        },
      });

      await page.goto("/dashboard/overview");
      await expect.poll(() => attemptsBeforeLogout).toBe(1);
      await expect(page.getByText("rl2@acme.e2e.test")).toBeVisible();

      await page.getByRole("button", { name: "Sign out" }).click();
      await page.waitForURL(/\/login/);

      // Wait longer than Retry-After: 3 to confirm the pending retry timer was aborted.
      await page.waitForTimeout(3500);

      expect(attemptsBeforeLogout).toBe(1);
      expect(dataRequestsAfterLogout).toBe(0);
    } finally {
      await ctx.close();
    }
  });

  test("d) 4 concurrent sections share one synchronized retry wave", async ({ browser, baseURL }) => {
    const { ctx, page } = await openSignedInPage(browser, baseURL);
    try {
      const waveRoutes = ["/api/controls", "/api/verification-runs", "/api/drift", "/api/reports"] as const;
      const attempts = new Map<string, number[]>();
      for (const r of waveRoutes) attempts.set(r, []);

      const okBodies: Record<string, unknown> = {
        "/api/controls": { controls: [CONTROL_FIXTURE] },
        "/api/verification-runs": {
          runs: [
            {
              id: "run-1",
              trigger: "SCHEDULED",
              state: "VERIFIED",
              startedAt: ISO,
              finishedAt: ISO,
              counts: { evaluated: 1, passed: 0, failed: 1, notAssessed: 0 },
            },
          ],
        },
        "/api/drift": { events: [] },
        "/api/reports": {
          reports: [
            {
              id: "rep-1",
              kind: "MONTHLY_ASSURANCE",
              periodStart: "2026-11-01T00:00:00Z",
              periodEnd: "2026-11-30T23:59:59Z",
              state: "READY",
              generatedAt: ISO,
              downloadUrl: "/api/reports/rep-1/download?format=csv",
              formats: ["CSV"],
              summary: { controlsVerified: 1, controlsFailing: 1, driftEvents: 0, remediations: 0 },
            },
          ],
        },
      };

      const overrides: Record<string, (route: Route) => Promise<void>> = {};
      for (const path of waveRoutes) {
        overrides[path] = async (route) => {
          const list = attempts.get(path)!;
          list.push(Date.now());
          if (list.length === 1) {
            await route.fulfill(json(429, { error: "rate_limited" }, { "Retry-After": "1" }));
            return;
          }
          await route.fulfill(json(200, okBodies[path]));
        };
      }

      await stubBaseDashboardApis(page, overrides);
      await page.goto("/dashboard/overview");

      await expect(page.getByText("No storage bucket is public")).toBeVisible();
      await expect(page.getByText("No drift recorded")).toBeVisible();
      await expect(page.getByText("Monthly assurance")).toBeVisible();
      await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);

      const t1s: number[] = [];
      const t2s: number[] = [];
      for (const path of waveRoutes) {
        const list = attempts.get(path)!;
        expect(list.length, `${path} should run once + retry once`).toBe(2);
        t1s.push(list[0]);
        t2s.push(list[1]);
      }

      const first429At = Math.min(...t1s);
      const minRetryAt = Math.min(...t2s);
      const maxRetryAt = Math.max(...t2s);
      expect(minRetryAt - first429At).toBeGreaterThanOrEqual(800);
      expect(maxRetryAt - minRetryAt).toBeLessThan(600);
    } finally {
      await ctx.close();
    }
  });

  test("e) apiPost write path on 429 does NOT retry (1 attempt)", async ({ browser, baseURL }) => {
    const { ctx, page } = await openSignedInPage(browser, baseURL);
    try {
      let postAttempts = 0;

      await stubBaseDashboardApis(page, {
        "/api/controls/TC-DATA-02/verify": async (route) => {
          if (route.request().method() === "POST") {
            postAttempts++;
            await route.fulfill(
              json(429, { error: "rate_limited", message: "Too many requests" }, { "Retry-After": "1" }),
            );
            return;
          }
          await route.fulfill(json(405, { error: "method_not_allowed" }));
        },
      });

      await page.goto("/dashboard/controls/TC-DATA-02");
      const verifyBtn = page.getByRole("button", { name: "Verify now" });
      await expect(verifyBtn).toBeVisible();
      await verifyBtn.click();

      await expect(page.getByRole("alert").filter({ hasText: /verify this control now failed/i })).toBeVisible();
      // Wait past Retry-After: 1 to verify no automatic retry happens on writes.
      await page.waitForTimeout(1600);

      expect(postAttempts).toBe(1);
    } finally {
      await ctx.close();
    }
  });
});
