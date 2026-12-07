import { test, expect } from "@playwright/test";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { newClient, login } from "../support/api";
import { signedIn, shot } from "../support/browser";

// Matrix A5 (roles and page/API access). Roles: ADMIN (adminA), SECOPS (secopsA), VIEWER (viewerA). LOCAL.
type Who = "adminA" | "secopsA" | "viewerA";
const PAGES: Array<[string, Record<Who, boolean>]> = [
  ["/dashboard/overview", { adminA: true, secopsA: true, viewerA: true }],
  ["/dashboard/controls", { adminA: true, secopsA: true, viewerA: true }],
  ["/dashboard/findings", { adminA: true, secopsA: true, viewerA: true }],
  ["/dashboard/assurance", { adminA: true, secopsA: true, viewerA: true }],
  ["/dashboard/reports", { adminA: true, secopsA: true, viewerA: true }],
  ["/dashboard/cloud-accounts", { adminA: true, secopsA: true, viewerA: true }],
  ["/dashboard/remediation", { adminA: true, secopsA: true, viewerA: true }],
  ["/dashboard/account/security", { adminA: true, secopsA: true, viewerA: true }],
  ["/dashboard/audit-trail", { adminA: true, secopsA: true, viewerA: false }],
  ["/dashboard/admin/users", { adminA: true, secopsA: false, viewerA: false }],
  // AUD-15: SECOPS has alert-route management access alongside ADMIN.
  ["/dashboard/admin/alert-routes", { adminA: true, secopsA: true, viewerA: false }],
  ["/dashboard/admin/api-keys", { adminA: true, secopsA: false, viewerA: false }],
  ["/dashboard/admin/settings", { adminA: true, secopsA: false, viewerA: false }],
  // operator consoles: closed to every customer role, including a customer's own ADMIN
  ["/dashboard/admin/platform", { adminA: false, secopsA: false, viewerA: false }],
  ["/dashboard/admin/leads", { adminA: false, secopsA: false, viewerA: false }],
];

for (const who of ["adminA", "secopsA", "viewerA"] as Who[]) {
  test(`page access by direct URL: ${PERSONAS[who].role}`, async ({ browser }) => {
    const { page, ctx } = await signedIn(browser, who);
    const wrong: string[] = [];
    for (const [path, allow] of PAGES) {
      await page.goto(path, { waitUntil: "domcontentloaded" });
      await page.waitForLoadState("networkidle").catch(() => {});
      const u = new URL(page.url());
      const denied = u.searchParams.has("denied") || u.pathname !== path;
      if (denied === allow[who]) wrong.push(`${path}: expected ${allow[who] ? "open" : "denied"}, got ${denied ? "denied -> " + u.pathname + u.search : "open"}`);
    }
    expect(wrong, wrong.join("\n")).toEqual([]);
    await ctx.close();
  });
}

test("a VIEWER's navigation does not offer what the role may not open", async ({ browser }) => {
  const { page } = await signedIn(browser, "viewerA");
  await page.goto("/dashboard/overview");
  const nav = page.getByRole("navigation", { name: "Product" });
  await expect(nav.getByRole("link", { name: "Controls" })).toBeVisible();
  for (const hidden of ["Users", "API keys", "Alert routes", "Settings", "Audit trail"]) {
    await expect(nav.getByRole("link", { name: hidden, exact: true }), `nav link ${hidden}`).toHaveCount(0);
  }
  await shot(page, "A5-viewer-overview-nav");
});

test("a VIEWER is not offered 'Generate' on Reports", async ({ browser }) => {
  const { page } = await signedIn(browser, "viewerA");
  await page.goto("/dashboard/reports/monthly");
  await expect(page.getByRole("heading", { name: "Reports", level: 1 })).toBeVisible();
  await expect(page.getByRole("button", { name: /generate/i })).toHaveCount(0);
});

const API_CASES: Array<{ name: string; method: "GET" | "POST" | "PUT"; path: string; body?: object; expect: Record<Who, "ok" | 403> }> = [
  { name: "list users", method: "GET", path: "/api/auth/users", expect: { adminA: "ok", secopsA: 403, viewerA: 403 } },
  // Documented edge policy (lib/api-authz.ts "broadly-readable"): listing key METADATA is open to roles the Go API admits;
  // only the dashboard page is ADMIN-only. Recorded as a finding below, asserted as documented here.
  { name: "list API keys (metadata only)", method: "GET", path: "/api/api-keys", expect: { adminA: "ok", secopsA: "ok", viewerA: 403 } },
  { name: "create API key", method: "POST", path: "/api/api-keys", body: {}, expect: { adminA: "ok", secopsA: 403, viewerA: 403 } },
  { name: "create alert route", method: "POST", path: "/api/alert-routes", body: {}, expect: { adminA: "ok", secopsA: "ok", viewerA: 403 } },
  { name: "read audit events", method: "GET", path: "/api/audit/events", expect: { adminA: "ok", secopsA: "ok", viewerA: 403 } },
  { name: "read controls", method: "GET", path: "/api/controls", expect: { adminA: "ok", secopsA: "ok", viewerA: "ok" } },
  { name: "start assessment", method: "POST", path: "/api/assessments", body: {}, expect: { adminA: "ok", secopsA: "ok", viewerA: 403 } },
  { name: "generate report", method: "POST", path: "/api/reports", body: {}, expect: { adminA: "ok", secopsA: "ok", viewerA: 403 } },
  { name: "switch an automated fix on", method: "PUT", path: "/api/remediation/actions/any-action", expect: { adminA: "ok", secopsA: 403, viewerA: 403 } },
  { name: "platform console data", method: "GET", path: "/api/admin/platform", expect: { adminA: 403, secopsA: 403, viewerA: 403 } },
  { name: "create an organisation", method: "POST", path: "/api/admin/platform/tenants", body: {}, expect: { adminA: 403, secopsA: 403, viewerA: 403 } },
];

for (const who of ["adminA", "secopsA", "viewerA"] as Who[]) {
  test(`API access through the BFF: ${PERSONAS[who].role}`, async () => {
    const c = await newClient();
    expect((await login(c, PERSONAS[who].email, PERSONA_PW)).status).toBe(200);
    const wrong: string[] = [];
    for (const k of API_CASES) {
      const r = await c.fetch(k.path, { method: k.method, data: k.body });
      const want = k.expect[who];
      const forbidden = r.status() === 403 || r.status() === 401;
      // "ok" = the edge let the role through (the request may still be rejected on its body, 400/404/409/5xx are not authz refusals)
      if (want === 403 ? !forbidden : forbidden) wrong.push(`${k.name} (${k.method} ${k.path}): expected ${want === 403 ? "refusal" : "allowed"}, got ${r.status()}`);
    }
    expect(wrong, wrong.join("\n")).toEqual([]);
  });
}

test("FINDING (informational): SECOPS can list API-key metadata through the API although the page is ADMIN-only", async () => {
  const c = await newClient();
  await login(c, PERSONAS.secopsA.email, PERSONA_PW);
  const r = await c.get("/api/api-keys");
  test.info().annotations.push({ type: "finding", description: `SECOPS GET /api/api-keys -> ${r.status()} (UI page /dashboard/admin/api-keys is ADMIN-only; edge policy lists it as broadly readable)` });
  const body = JSON.stringify(await r.json().catch(() => ({})));
  expect(body, "a key list must never contain a key secret").not.toMatch(/tck_[0-9a-f]{64}/);
});
