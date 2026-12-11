import { test, expect, type APIRequestContext, type Browser } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { newClient, login, get, post, enrolMfa, createSettledUser } from "../support/api";

// TRI-UX-GAPS-01 on STAGING. Synthetic identities only. Values are kept in STG_QA_CREDS (0600) and never logged.
// The founder creates ONE synthetic ADMIN with a temporary password from that file; this run settles it, enrols
// its MFA, creates a SECOPS and a VIEWER through the admin API, runs the checks, and deactivates the two it created.

type Who = { email: string; password: string; mfaSecret?: string; id?: string };
type Creds = { admin: Who & { tempPassword?: string }; secops?: Who; viewer?: Who; customer?: Who };
const FILE = process.env.STG_QA_CREDS!;
const SHOTS = process.env.E2E_EVIDENCE_DIR ?? path.join(__dirname, "..", "test-results", "staging");
const load = (): Creds => JSON.parse(fs.readFileSync(FILE, "utf8"));
const save = (c: Creds) => fs.writeFileSync(FILE, JSON.stringify(c, null, 2), { mode: 0o600 });
const pw = () => `Stg!${randomBytes(12).toString("base64url")}9a`;

async function signIn(w: Who): Promise<APIRequestContext> {
  const c = await newClient();
  const r = await login(c, w.email, w.password, w.mfaSecret);
  if (r.status !== 200) throw new Error(`${w.email} sign-in -> ${r.status}`);
  return c;
}
async function page(browser: Browser, c: APIRequestContext) {
  const ctx = await browser.newContext({ storageState: await c.storageState() });
  return { ctx, page: await ctx.newPage() };
}
async function fullShot(p: import("@playwright/test").Page, name: string) {
  fs.mkdirSync(SHOTS, { recursive: true });
  await p.waitForTimeout(2000);
  await p.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
}

test.describe.serial("TRI-UX-GAPS-01 on staging", () => {
  test("settle the synthetic admin (forced password change, MFA) and create SECOPS + VIEWER", async () => {
    const cr = load();
    if (cr.admin.tempPassword) {
      const c = await newClient();
      const first = await login(c, cr.admin.email, cr.admin.tempPassword);
      expect(first.status, "first sign-in with the founder-set temporary password").toBe(200);
      const final = pw();
      expect((await post(c, "/api/auth/reset-password", { password: final })).status, "forced password change").toBe(200);
      cr.admin.password = final;
      delete cr.admin.tempPassword;
      save(cr);
      await c.dispose();
    }
    let c = await newClient();
    const r = await login(c, cr.admin.email, cr.admin.password, cr.admin.mfaSecret);
    expect(r.status).toBe(200);
    if (r.body.mfa_enrol_required) {
      cr.admin.mfaSecret = await enrolMfa(c);
      save(cr);
      await c.dispose();
      c = await signIn(cr.admin);
    }
    expect((await get(c, "/api/auth/me")).status).toBe(200);
    for (const [key, role] of [["secops", "SECOPS"], ["viewer", "VIEWER"]] as const) {
      if (cr[key]) continue;
      const email = `claude-stg-${key}-20261209@example.invalid`;
      const password = pw();
      const u = await createSettledUser(c, { email, name: `Claude staging ${role} (synthetic)`, role, password });
      cr[key] = { email, password, id: u.id };
      save(cr);
      await u.client.dispose();
    }
    await c.dispose();
    // Privileged roles are sent to MFA enrolment before any other page (C4): enrol where the server asks for it.
    for (const key of ["secops", "viewer"] as const) {
      const w = cr[key]!;
      if (w.mfaSecret) continue;
      const u = await newClient();
      const l = await login(u, w.email, w.password);
      expect(l.status, `${key} sign-in`).toBe(200);
      if (l.body.mfa_enrol_required) {
        w.mfaSecret = await enrolMfa(u);
        save(cr);
      }
      test.info().annotations.push({ type: "mfa", description: `${key}: enrolment required=${Boolean(l.body.mfa_enrol_required)}` });
      await u.dispose();
    }
  });

  for (const key of ["admin", "secops", "viewer"] as const) {
    test(`${key}: /dashboard/evidence redirects to /dashboard/reports/evidence`, async ({ browser }) => {
      const w = load()[key]!;
      const c = await signIn(w);
      const { ctx, page: p } = await page(browser, c);
      await p.goto("/dashboard/evidence", { waitUntil: "domcontentloaded" });
      await expect(p).toHaveURL(/^https:\/\/staging\.tricognita\.com\/dashboard\/reports\/evidence$/);
      await expect(p.locator("body")).not.toContainText(/not available in the beta/i);
      await fullShot(p, `STG_TRI-UX-GAPS-01_evidence_redirect_${key}`);
      await ctx.close();
      await c.dispose();
    });
  }

  test("signed out: /dashboard/evidence asks for sign-in; /api/export is 401", async ({ browser }) => {
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    await p.goto("/dashboard/evidence");
    await expect(p).toHaveURL(/\/login\?next=%2Fdashboard%2Fevidence/);
    await ctx.close();
    const anon = await newClient();
    expect((await get(anon, "/api/export?format=json")).status).toBe(401);
    await anon.dispose();
  });

  test("/api/export in the platform tenant answers 410 export_moved for every role", async () => {
    for (const key of ["admin", "secops", "viewer"] as const) {
      const c = await signIn(load()[key]!);
      for (const fmt of ["json", "csv"]) {
        const r = await get(c, `/api/export?format=${fmt}`);
        expect(r.status, `${key} format=${fmt}`).toBe(410);
        expect(r.body.error).toBe("export_moved");
      }
      await c.dispose();
    }
  });

  test("/api/export for a customer-tenant user answers 403", async () => {
    const cu = load().customer;
    test.skip(!cu, "no customer-tenant synthetic user in STG_QA_CREDS");
    const c = await signIn(cu!);
    expect((await get(c, "/api/export?format=json")).status).toBe(403);
    await c.dispose();
  });

  test("a real report downloads as CSV and JSON", async ({ browser }) => {
    const c = await signIn(load().admin);
    let list = await get(c, "/api/reports");
    expect(list.status).toBe(200);
    let rep = (list.body.reports ?? []).find((r: { downloadUrl?: string }) => r.downloadUrl);
    if (!rep) {
      const now = new Date();
      const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString();
      const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
      const g = await post(c, "/api/reports", { kind: "MONTHLY_ASSURANCE", periodStart: start, periodEnd: end });
      expect([200, 201]).toContain(g.status);
      list = await get(c, "/api/reports");
      rep = (list.body.reports ?? []).find((r: { downloadUrl?: string }) => r.downloadUrl);
    }
    expect(rep, "a report with a download link").toBeTruthy();
    for (const fmt of ["csv", "json"]) {
      const r = await c.get(String(rep.downloadUrl).replace(/format=[a-z]+/i, `format=${fmt}`));
      expect(r.status(), fmt).toBe(200);
      const buf = await r.body();
      expect(buf.length, `${fmt} body`).toBeGreaterThan(0);
      if (fmt === "json") expect(() => JSON.parse(buf.toString("utf8")), "JSON download parses").not.toThrow();
    }
    test.info().annotations.push({ type: "report", description: `report ${rep.id} kind=${rep.kind}` });
    const { ctx, page: p } = await page(browser, c);
    await p.goto("/dashboard/reports", { waitUntil: "domcontentloaded" });
    await fullShot(p, "STG_TRI-UX-GAPS-01_reports_admin");
    await ctx.close();
    await c.dispose();
  });

  test("an existing staging scan exports as JSON and CSV", async ({ browser }) => {
    const c = await signIn(load().admin);
    const list = await get(c, "/api/scans");
    const scans: Array<{ id: string; status?: string; state?: string }> = Array.isArray(list.body?.scans) ? list.body.scans : [];
    const done = scans.find((s) => /complete|succeeded|done/i.test(String(s.status ?? s.state ?? "")));
    test.info().annotations.push({ type: "scans", description: `GET /api/scans -> ${list.status}, ${scans.length} scans, completed=${done ? done.id : "none"}` });
    test.skip(list.status !== 200 || !done, `no completed scan in this tenant (GET /api/scans -> ${list.status}, ${scans.length} scans)`);
    for (const fmt of ["json", "csv"]) {
      const r = await c.get(`/api/scans/${done!.id}/export?format=${fmt}`);
      expect(r.status(), fmt).toBe(200);
      expect((await r.body()).length).toBeGreaterThan(0);
    }
    const { ctx, page: p } = await page(browser, c);
    await p.goto(`/dashboard/scans/${done!.id}`, { waitUntil: "domcontentloaded" });
    await fullShot(p, "STG_TRI-UX-GAPS-01_scan_export_admin");
    await ctx.close();
    await c.dispose();
  });

  test("cleanup: deactivate the SECOPS and VIEWER created by this run", async () => {
    const cr = load();
    const c = await signIn(cr.admin);
    for (const key of ["secops", "viewer"] as const) {
      const id = cr[key]?.id;
      if (!id) continue;
      const r = await c.fetch(`/api/auth/users/${id}`, { method: "PATCH", data: { status: "deactivated" } });
      expect(r.status(), `deactivate ${key}`).toBe(200);
    }
    await c.dispose();
  });
});
