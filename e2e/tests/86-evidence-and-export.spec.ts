import { test, expect } from "@playwright/test";
import { newClient, login, get, post } from "../support/api";
import { signedIn, shot } from "../support/browser";
import { PLATFORM_EMAIL, PERSONA_PW } from "../support/env";
import { PERSONAS, readState } from "../support/personas";

// TRI-UX-GAPS-01: /dashboard/evidence lands on the live evidence screen, the legacy disk-read /api/export is retired
// with 410 Gone (still 401/403 first), and the live export routes keep working.

test.describe("TRI-UX-GAPS-01 evidence route and export retirement", () => {
  for (const who of ["adminA", "secopsA", "viewerA"] as const) {
    test(`${who}: /dashboard/evidence redirects to /dashboard/reports/evidence`, async ({ browser }) => {
      const { page } = await signedIn(browser, who);
      await page.goto("/dashboard/evidence", { waitUntil: "domcontentloaded" });
      await expect(page).toHaveURL(/\/dashboard\/reports\/evidence$/);
      await expect(page.locator("body")).not.toContainText(/not available in the beta/i);
      if (who === "adminA") {
        await page.waitForTimeout(1500);
        await shot(page, "TRI-UX-GAPS-01_evidence_redirect_adminA");
      }
    });
  }

  test("signed out, /dashboard/evidence asks for sign-in first", async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.goto("/dashboard/evidence");
    await expect(page).toHaveURL(/\/login\?next=%2Fdashboard%2Fevidence/);
    await ctx.close();
  });

  test("legacy /api/export: 401 signed out, 403 for a customer tenant", async () => {
    const anon = await newClient();
    expect((await get(anon, "/api/export?format=json")).status).toBe(401);
    await anon.dispose();
    const c = await newClient();
    expect((await login(c, PERSONAS.adminA.email, PERSONA_PW)).status).toBe(200);
    expect((await get(c, "/api/export?format=json")).status).toBe(403);
    await c.dispose();
  });

  test("legacy /api/export: 410 Gone for the platform administrator, naming the live exports", async () => {
    const st = readState();
    test.skip(!st.platformMfaSecret, "platform MFA not enrolled");
    const c = await newClient();
    expect((await login(c, PLATFORM_EMAIL, PERSONA_PW, st.platformMfaSecret)).status).toBe(200);
    for (const fmt of ["json", "csv"]) {
      const r = await get(c, `/api/export?format=${fmt}`);
      expect(r.status, `format=${fmt}`).toBe(410);
      expect(r.body.error).toBe("export_moved");
      expect(JSON.stringify(r.body.use)).toContain("/api/reports/{id}/download");
    }
    await c.dispose();
  });

  test("live exports still work: a generated report downloads as CSV and JSON", async ({ browser }) => {
    const c = await newClient();
    expect((await login(c, PERSONAS.adminA.email, PERSONA_PW)).status).toBe(200);
    const now = new Date();
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const gen = await post(c, "/api/reports", { kind: "MONTHLY_ASSURANCE", periodStart: start.toISOString(), periodEnd: end.toISOString() });
    expect([200, 201], `generate -> ${gen.status} ${JSON.stringify(gen.body).slice(0, 120)}`).toContain(gen.status);
    const list = await get(c, "/api/reports");
    expect(list.status).toBe(200);
    const withUrl = (list.body.reports ?? []).find((r: { downloadUrl?: string }) => r.downloadUrl);
    expect(withUrl, "a report with a download link").toBeTruthy();
    for (const fmt of ["csv", "json"]) {
      const url = String(withUrl.downloadUrl).replace(/format=[a-z]+/i, `format=${fmt}`);
      const r = await c.get(url);
      expect(r.status(), `${fmt} ${url}`).toBe(200);
      expect((await r.body()).length, `${fmt} body`).toBeGreaterThan(0);
    }
    await c.dispose();
    const { page } = await signedIn(browser, "adminA");
    await page.goto("/dashboard/reports", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1500);
    await shot(page, "TRI-UX-GAPS-01_reports_live_exports_adminA");
  });

  test("live exports still work: scan export (when a scan exists)", async () => {
    const c = await newClient();
    expect((await login(c, PERSONAS.adminA.email, PERSONA_PW)).status).toBe(200);
    const list = await get(c, "/api/scans");
    const scans = Array.isArray(list.body?.scans) ? list.body.scans : [];
    test.skip(list.status !== 200 || scans.length === 0, `no scan to export on this stack (GET /api/scans -> ${list.status}, ${scans.length} scans)`);
    const r = await c.get(`/api/scans/${scans[0].id}/export?format=json`);
    expect(r.status()).toBe(200);
    await c.dispose();
  });
});
