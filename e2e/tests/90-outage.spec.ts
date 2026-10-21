import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { newClient, login } from "../support/api";
import { signedIn, shot } from "../support/browser";

// Matrix A25 (honest outage behaviour) with a REAL outage: the disposable stack's own Go API is stopped, then restarted.
// Runs last (file 90) and serially; it restores the API in afterAll.
const ctl = (a: "stop" | "start") => execFileSync("bash", [path.join(__dirname, "..", "stack", "api-ctl.sh"), a], { encoding: "utf8" });
test.describe.configure({ mode: "serial", timeout: 300_000 });

test.describe("A25 API outage", () => {
  test.afterAll(() => { try { ctl("start"); } catch { /* already running */ } });

  test("with the API stopped: data pages say they could not load and state no empty fact; the BFF answers 5xx; the same session recovers", async ({ browser }) => {
    const { page, token: _t } = await signedIn(browser, "adminA");
    await page.goto("/dashboard/controls");
    await expect(page.getByText("27 controls in your baseline")).toBeVisible();
    // an authenticated BFF client that is signed in BEFORE the outage
    const c = await newClient();
    expect((await login(c, PERSONAS.adminA.email, PERSONA_PW)).status).toBe(200);

    ctl("stop");
    try {
      const bad: string[] = [];
      for (const p of ["/dashboard/controls", "/dashboard/findings", "/dashboard/overview", "/dashboard/assurance/history", "/dashboard/reports/evidence"]) {
        await page.goto(p);
        await page.waitForTimeout(4000);
        const alert = await page.getByRole("alert").filter({ hasText: /./ }).count();
        const t = await page.locator("main").first().innerText();
        const claimsEmpty = /No findings\b|No evidence yet|No verification has run yet|No runs|0 open of 0|PASSING\s*\n?\s*0\b/i.test(t);
        const couldNotLoad = /could not load|couldn't load|unavailable|unreachable|did not complete/i.test(t);
        const wrongDenial = /do not have access/i.test(t); // an outage must not be reported as a permission problem
        if ((alert === 0 && !couldNotLoad) || claimsEmpty || wrongDenial) bad.push(`${p}: alert=${alert} couldNotLoad=${couldNotLoad} emptyClaim=${claimsEmpty} outageShownAsAccessDenied=${wrongDenial}`);
        if (p === "/dashboard/controls") await shot(page, "A25-controls-real-outage");
      }
      expect(bad, bad.join("\n")).toEqual([]);

      for (const ep of ["/api/controls", "/api/findings", "/api/cloud-accounts"]) {
        const r = await c.get(ep);
        expect(r.status(), ep).toBeGreaterThanOrEqual(500);
      }
      // a write is not reported as done
      const w = await c.post("/api/api-keys", { data: { name: "outage-probe", scopes: ["scan:read"], expiry_days: 1 } });
      expect(w.status()).toBeGreaterThanOrEqual(500);
      // sign-in itself must not be a false success while identity (Go) is down
      const l = await (await newClient()).post("/api/auth/login", { data: { email: PERSONAS.viewerA.email, password: PERSONA_PW } });
      expect(l.status(), "sign-in with the identity service down").toBeGreaterThanOrEqual(500);
    } finally {
      ctl("start");
    }
    await page.goto("/dashboard/controls");
    await expect(page.getByText("27 controls in your baseline")).toBeVisible({ timeout: 45_000 });
    expect((await c.get("/api/controls")).status()).toBe(200);
  });
});
