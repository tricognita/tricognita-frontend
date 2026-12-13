import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { signedIn, shot } from "../support/browser";
import { newClient } from "../support/api";

/**
 * F3: every legacy dashboard route (app/dashboard/(legacy)) that can render synthetic demo data is behind ONE allow-list
 * (lib/legacy-gate.ts, enforced in middleware.ts). The route list is read from the source tree, so a legacy page added
 * later is exercised (and fails here until it is classified).
 */
const LEGACY_DIR = path.join(__dirname, "..", "..", "app", "dashboard", "(legacy)");
function legacyRoutes(dir = LEGACY_DIR, base = ""): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) out.push(...legacyRoutes(path.join(dir, e.name), `${base}/${e.name}`));
    else if (e.name === "page.tsx" && base) out.push(`/dashboard${base}`);
  }
  return out;
}
const ROUTES = legacyRoutes();
// Platform operator consoles stay live, but only for the platform tenant: a tenant ADMIN is sent away.
const OPERATOR = /^\/dashboard\/admin\/(commercial|feedback|insights|leads|operations|pilot-health|platform|trace)$/;
const DEMO_CLAIMS = /synthetic demo data|renders against synthetic|Acme Technologies|Demo data\b|demo mode|illustrative/i;
const TOUR = (p: Page) => p.getByRole("dialog", { name: /guided tour/i });

async function settle(page: Page) {
  await page.waitForLoadState("domcontentloaded");
  await page.waitForTimeout(1500); // legacy pages poll; networkidle never arrives
}

async function classify(page: Page, route: string) {
  const resp = await page.goto(route, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await settle(page);
  const url = new URL(page.url());
  const body = await page.locator("body").innerText();
  return { status: resp?.status() ?? 0, path: url.pathname, search: url.search, body };
}

test.describe("F3 legacy dashboard routes are gated", () => {
  test("the legacy tree was found", () => {
    expect(ROUTES.length).toBeGreaterThan(30);
  });

  test("direct navigation as a tenant ADMIN: every legacy URL is redirected to a live product page or answered 404 'not available'; no demo claims, no tour", async ({ browser }) => {
    test.setTimeout(900_000);
    const { page } = await signedIn(browser, "adminA");
    const rows: string[] = [];
    const bad: string[] = [];
    for (const route of ROUTES) {
      const r = await classify(page, route);
      const redirected = r.path !== route;
      const unavailable = !redirected && r.status === 404 && /not available in the beta/i.test(r.body);
      rows.push(`${route} -> ${redirected ? r.path + r.search : "(same)"} [${r.status}] ${redirected ? "REDIRECTED" : unavailable ? "UNAVAILABLE" : "EXPOSED"}`);
      if (!redirected && !unavailable) bad.push(`${route}: served (${r.status})`);
      if (DEMO_CLAIMS.test(r.body)) bad.push(`${route}: demo claim on the resulting page ${r.path}`);
      if (await TOUR(page).count()) bad.push(`${route}: guided tour rendered on ${r.path}`);
      if (redirected && !OPERATOR.test(route)) {
        // a redirect must land on a LIVE product page, not on another legacy page
        expect(r.path, `${route} landed on ${r.path}`).toMatch(/^\/dashboard\/(overview|controls|findings|assurance|audit-trail|cloud-accounts|reports|admin\/(users|settings|alert-routes|api-keys))/);
      }
    }
    console.log("LEGACY GATE (tenant ADMIN)\n" + rows.join("\n"));
    test.info().annotations.push({ type: "legacy-gate", description: rows.join("\n") });
    expect(bad, bad.join("\n")).toEqual([]);
    await page.goto("/dashboard/aria");
    await shot(page, "F3-legacy-unavailable");
  });

  test("an unavailable legacy URL shows the explicit page, not synthetic figures, and does not echo the path", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    const r = await classify(page, "/dashboard/soc");
    expect(r.status).toBe(404);
    expect(r.path).toBe("/dashboard/soc");
    await expect(page.getByRole("heading", { name: /not available in the beta/i })).toBeVisible();
    await expect(page.getByRole("link", { name: "Go to Overview" })).toBeVisible();
    expect(await page.locator("#product-main").innerText()).not.toMatch(/\b\d{2,3}\s?%|Acme|synthetic|incident|\/dashboard\/soc/i);
  });

  test("refreshed session: reload keeps the gate, a brand new context with the same cookies hits it too, and no tour appears", async ({ browser }) => {
    const { ctx, page } = await signedIn(browser, "adminA");
    await classify(page, "/dashboard/aria");
    await page.reload();
    await settle(page);
    await expect(page.getByRole("heading", { name: /not available in the beta/i })).toBeVisible();
    // redirected legacy URL, then reload: lands on the live page and stays there
    await classify(page, "/dashboard/compliance");
    expect(new URL(page.url()).pathname).toBe("/dashboard/controls");
    await page.reload();
    await settle(page);
    expect(new URL(page.url()).pathname).toBe("/dashboard/controls");
    // a fresh browser context restored from the session cookies (a refreshed session)
    const state = await ctx.storageState();
    const ctx2 = await browser.newContext({ storageState: state });
    const p2 = await ctx2.newPage();
    const r2 = await classify(p2, "/dashboard/queue");
    expect(r2.status).toBe(404);
    await expect(p2.getByRole("heading", { name: /not available in the beta/i })).toBeVisible();
    // a first-time visitor (tour never dismissed) must still see no tour on live pages
    await p2.evaluate(() => window.localStorage.clear());
    for (const live of ["/dashboard/overview", "/dashboard/controls"]) {
      await p2.goto(live);
      await settle(p2);
      await expect(TOUR(p2)).toHaveCount(0);
      expect(await p2.locator("body").innerText()).not.toMatch(DEMO_CLAIMS);
    }
    await ctx2.close();
    // once the session is gone the gate never leaks the route: sign-in comes first
    const anon = await browser.newContext();
    const pa = await anon.newPage();
    await pa.goto("/dashboard/aria");
    await expect(pa).toHaveURL(/\/login\?next=%2Fdashboard%2Faria/);
    await anon.close();
    const c = await newClient();
    expect((await c.get("/dashboard/aria", { maxRedirects: 0 })).status()).toBe(307);
  });

  test("API failure while opening legacy URLs: still the gate, never figures; a 502 on every /api call changes nothing", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    await page.route("**/api/**", (r) => (r.request().url().includes("/api/auth/") ? r.continue() : r.fulfill({ status: 502, contentType: "application/json", body: "{}" })));
    for (const route of ["/dashboard/compliance", "/dashboard/findings-legacy", "/dashboard/aria", "/dashboard/incidents", "/dashboard/executive", "/dashboard/exports"]) {
      const r = await classify(page, route);
      expect(r.body, route).not.toMatch(DEMO_CLAIMS);
      expect(r.body, `${route}: figures while the API fails`).not.toMatch(/\b\d{2,3}\s?%/);
      expect(r.status === 404 || r.path !== route, `${route} was served`).toBe(true);
    }
    await page.unroute("**/api/**");
  });

  test("RBAC still decides first: a VIEWER is denied (not 'unavailable') on admin-only legacy URLs, and a tenant ADMIN cannot open operator consoles", async ({ browser }) => {
    const v = await signedIn(browser, "viewerA");
    const r = await classify(v.page, "/dashboard/users");
    expect(r.search).toMatch(/denied=/);
    const a = await signedIn(browser, "adminA");
    for (const c of ["platform", "leads", "commercial", "trace"]) {
      const x = await classify(a.page, `/dashboard/admin/${c}`);
      expect(x.search, c).toMatch(/denied=/);
    }
  });
});
