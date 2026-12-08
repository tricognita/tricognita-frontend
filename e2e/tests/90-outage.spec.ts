import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { newClient, login } from "../support/api";
import { signedIn, shot } from "../support/browser";

// Matrix A25 (honest outage behaviour) and F4 (an outage is never reported as an authorization failure).
// The outage is REAL: the disposable stack's own Go API is stopped, then restarted. Runs last (file 90), serially.
const ctl = (a: "stop" | "start") => execFileSync("bash", [path.join(__dirname, "..", "stack", "api-ctl.sh"), a], { encoding: "utf8" });
test.describe.configure({ mode: "serial", timeout: 300_000 });

const DENIED = /do not have access/i;
const COULD_NOT = /could not (load|check)|couldn't load|unavailable|unreachable|did not complete/i;
// Every product screen that gates on the session role (NotAuthorizedState) or reads through a QueryBoundary.
const SCREENS = [
  "/dashboard/controls", "/dashboard/findings", "/dashboard/overview", "/dashboard/assurance/history",
  "/dashboard/reports", "/dashboard/reports/evidence", "/dashboard/reports/monthly", "/dashboard/reports/assurance-record", "/dashboard/reports/customer-review",
  "/dashboard/audit-trail", "/dashboard/cloud-accounts", "/dashboard/remediation", "/dashboard/operations",
  "/dashboard/admin/users", "/dashboard/admin/api-keys", "/dashboard/admin/alert-routes", "/dashboard/admin/settings",
];

test.describe("F4 authorization failure and outage are different states", () => {
  test.afterAll(() => { try { ctl("start"); } catch { /* already running */ } });

  test("a REAL 403 (VIEWER, Go up) says 'do not have access'; it never says the service is unavailable", async ({ browser }) => {
    const { page } = await signedIn(browser, "viewerA");
    for (const p of ["/dashboard/remediation", "/dashboard/operations"]) {
      await page.goto(p);
      await expect(page.getByText(DENIED), p).toBeVisible();
      expect(await page.locator("#product-main").innerText(), p).not.toMatch(/could not check your access|unavailable/i);
    }
    const c = await newClient();
    await login(c, PERSONAS.viewerA.email, PERSONA_PW);
    expect((await c.get("/api/audit-trail")).status(), "BFF refuses the role with 403, not 5xx").toBe(403);
  });

  test("data API answers: 403 -> access denied wording, 503 -> could-not-load wording (evidence page, injected at the browser edge)", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    await page.route("**/api/evidence", (r) => r.fulfill({ status: 403, contentType: "application/json", body: '{"error":"forbidden"}' }));
    await page.goto("/dashboard/reports/evidence");
    await expect(page.getByRole("alert").filter({ hasText: DENIED }).first()).toBeVisible();
    expect(await page.locator("#product-main").innerText()).not.toMatch(/could not load/i);
    await page.unroute("**/api/evidence");
    await page.route("**/api/evidence", (r) => r.fulfill({ status: 503, contentType: "application/json", body: '{"error":"database_unavailable"}' }));
    await page.goto("/dashboard/reports/evidence");
    await expect(page.getByRole("alert").filter({ hasText: /could not load/i }).first()).toBeVisible();
    expect(await page.locator("#product-main").innerText()).not.toMatch(DENIED);
    await shot(page, "F4-evidence-503-could-not-load");
  });

  test("Go stopped: every role-gated screen says it could not check access / load; none claims an empty fact or an access denial; BFF answers 5xx; writes are not reported done", async ({ browser }) => {
    test.setTimeout(600_000);
    const { page } = await signedIn(browser, "adminA");
    await page.goto("/dashboard/controls");
    await expect(page.getByText("27 controls in your baseline")).toBeVisible();
    const c = await newClient();
    expect((await login(c, PERSONAS.adminA.email, PERSONA_PW)).status).toBe(200);
    ctl("stop");
    const bad: string[] = [];
    for (const p of SCREENS) {
      await page.goto(p);
      await page.waitForTimeout(3500);
      const alert = await page.getByRole("alert").filter({ hasText: /./ }).count();
      const t = await page.locator("#product-main").innerText().catch(() => "");
      const claimsEmpty = /No findings\b|No evidence yet|No verification has run yet|No runs|0 open of 0|PASSING\s*\n?\s*0\b/i.test(t);
      const couldNot = COULD_NOT.test(t);
      const wrongDenial = DENIED.test(t); // an outage must not be reported as a permission problem
      if ((alert === 0 && !couldNot) || claimsEmpty || wrongDenial) bad.push(`${p}: alert=${alert} couldNot=${couldNot} emptyClaim=${claimsEmpty} outageShownAsAccessDenied=${wrongDenial}`);
      if (p === "/dashboard/reports/evidence") await shot(page, "F4-evidence-go-stopped");
      if (p === "/dashboard/controls") await shot(page, "A25-controls-real-outage");
    }
    expect(bad, bad.join("\n")).toEqual([]);

    // the BFF itself answers with a server error for reads and writes, and /api/auth/me is 503 (not 401: the user is still signed in)
    for (const ep of ["/api/controls", "/api/findings", "/api/cloud-accounts", "/api/evidence"]) {
      expect((await c.get(ep)).status(), ep).toBeGreaterThanOrEqual(500);
    }
    const me = await c.get("/api/auth/me");
    expect(me.status(), "identity outage must not look like 'signed out'").toBe(503);
    const w = await c.post("/api/api-keys", { data: { name: "outage-probe", scopes: ["scan:read"], expiry_days: 1 } });
    expect(w.status()).toBeGreaterThanOrEqual(500);
    // a real 403 is still a 403 during the outage: the edge decides it without Go
    const v = await newClient();
    // (VIEWER cannot sign in while identity is down, so assert the edge boundary with an anonymous call instead)
    expect((await v.get("/api/audit-trail")).status()).toBe(401);

    // sign-in itself must not succeed, and must not blame the user's credentials
    const l = await (await newClient()).post("/api/auth/login", { data: { email: PERSONAS.viewerA.email, password: PERSONA_PW } });
    expect(l.status(), "sign-in with the identity service down").toBeGreaterThanOrEqual(500);
    const anon = await browser.newContext();
    const lp = await anon.newPage();
    await lp.goto("/login");
    await lp.locator("#email").fill(PERSONAS.viewerA.email);
    await lp.locator("#password").fill(PERSONA_PW);
    await lp.getByRole("button", { name: "Sign in to Tricognita" }).click();
    await expect(lp.getByText(/unavailable right now/i)).toBeVisible({ timeout: 30_000 });
    expect(await lp.locator("body").innerText()).not.toMatch(/incorrect/i);
    expect(new URL(lp.url()).pathname).toBe("/login");
    await shot(lp, "F4-signin-while-down");
    await anon.close();

    // recovery: restart Go; the already-open page recovers with "Try again" (no reload), the same session works, and sign-in works again
    await page.goto("/dashboard/reports/evidence");
    await page.waitForTimeout(2500);
    ctl("start");
    const retry = page.getByRole("button", { name: "Try again" }).first();
    await expect(retry).toBeVisible();
    await retry.click();
    await expect(page.getByText(/could not check your access/i)).toHaveCount(0, { timeout: 45_000 });
    await expect(page.getByRole("heading", { name: "Evidence", exact: true })).toBeVisible();
    await page.goto("/dashboard/controls");
    await expect(page.getByText("27 controls in your baseline")).toBeVisible({ timeout: 45_000 });
    expect((await c.get("/api/controls")).status()).toBe(200);
    expect((await c.get("/api/auth/me")).status()).toBe(200);
    const again = await newClient();
    expect((await login(again, PERSONAS.viewerA.email, PERSONA_PW)).status, "sign-in after recovery").toBe(200);
  });
});
