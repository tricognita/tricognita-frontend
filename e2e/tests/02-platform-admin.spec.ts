import { test, expect, type APIRequestContext } from "@playwright/test";
import { newClient, login, post, get, enrolMfa, createSettledUser } from "../support/api";
import { PLATFORM_EMAIL, PERSONA_PW } from "../support/env";
import { PERSONAS, readState } from "../support/personas";
import { signedIn, shot } from "../support/browser";

/**
 * F1 against the CANONICAL contract (handoffs/R-contract.md: Go returns tenant_id = the tenant slug, no shim).
 * Proves through the real Go API and BFF: platform admin permissions, organisation creation, platform consoles,
 * and the negative cross-tenant cases (a tenant admin cannot create organisations or see another tenant).
 */
test.describe.configure({ mode: "serial" });

const RUN = Date.now().toString(36);
const NEW_SLUG = `e2e-r-${RUN}`;
const CONSOLES = ["commercial", "feedback", "insights", "leads", "operations", "pilot-health", "platform", "trace"];
const DEMO = /synthetic demo data|renders against synthetic|Acme Technologies|Demo data\b|demo mode/i;
let platform: APIRequestContext;
let newAdmin: { id: string; client: APIRequestContext };
const NEW_ADMIN_EMAIL = `admin.${RUN}@${NEW_SLUG}.e2e.test`;

test.beforeAll(async () => {
  const st = readState();
  if (!st.platformMfaSecret) throw new Error("platform MFA not enrolled (global setup did not run)");
  platform = await newClient();
  const r = await login(platform, PLATFORM_EMAIL, PERSONA_PW, st.platformMfaSecret);
  expect(r.status, "platform admin sign-in (password + TOTP)").toBe(200);
  expect(r.body.mfa_required).toBeFalsy();
});

test.describe("platform admin (platform tenant, MFA verified)", () => {
  test("is recognised as the platform tenant: every platform-only API answers 200, none 403", async () => {
    const bad: string[] = [];
    for (const ep of ["/api/admin/commercial", "/api/admin/platform", "/api/admin/pilot-health", "/api/admin/insights", "/api/admin/leads", "/api/admin/feedback", "/api/admin/ops"]) {
      const r = await platform.get(ep);
      if (r.status() === 403 || r.status() >= 500 || r.status() === 401) bad.push(`${ep} -> ${r.status()}`);
    }
    expect(bad, bad.join("\n")).toEqual([]);
    expect((await get(platform, "/api/auth/me")).body.role).toBe("ADMIN");
  });

  test("creates an organisation through the product endpoint; duplicate and invalid slugs are refused", async () => {
    const ok = await post(platform, "/api/admin/platform/tenants", { name: `E2E R ${RUN} (synthetic)`, slug: NEW_SLUG });
    expect([200, 201], JSON.stringify(ok.body)).toContain(ok.status);
    const dup = await post(platform, "/api/admin/platform/tenants", { name: "dup", slug: NEW_SLUG });
    expect(dup.status).toBe(409);
    for (const slug of ["", "Has Space", "UPPER", "a", "x".repeat(80), "../etc"]) {
      const bad = await post(platform, "/api/admin/platform/tenants", { name: "bad", slug });
      expect([400, 422], `slug ${JSON.stringify(slug).slice(0, 20)} -> ${bad.status}`).toContain(bad.status);
    }
  });

  test("invites the new organisation's first ADMIN into THAT tenant (slug round trip), who can then sign in", async () => {
    const inv = await post(platform, "/api/auth/users", { email: NEW_ADMIN_EMAIL, name: "R Admin", role: "ADMIN", tenantId: NEW_SLUG });
    expect(inv.status, JSON.stringify(inv.body)).toBe(201);
    expect(inv.body.user.tenantId ?? inv.body.user.tenant_id, "the user landed in the named tenant, by slug").toBe(NEW_SLUG);
    const id = inv.body.user.id as string;
    const tmp = `Tmp!${RUN}Qq9aaZ`;
    expect((await post(platform, "/api/auth/admin-reset-password", { userId: id, tempPassword: tmp })).status).toBe(200);
    const c = await newClient();
    expect((await login(c, NEW_ADMIN_EMAIL, tmp)).status).toBe(200);
    expect((await post(c, "/api/auth/reset-password", { password: PERSONA_PW })).status).toBe(200);
    expect((await login(c, NEW_ADMIN_EMAIL, PERSONA_PW)).status, "a completed forced change ends the session; sign in again").toBe(200);
    const adminMfaSecret = await enrolMfa(c);
    expect((await login(c, NEW_ADMIN_EMAIL, PERSONA_PW, adminMfaSecret)).status).toBe(200);
    newAdmin = { id, client: c };
    // the new organisation is in the platform inventory (the commercial view lists tenants that have users)
    expect(await (await platform.get("/api/admin/commercial")).text()).toContain(NEW_SLUG);
    const me = await get(c, "/api/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.role).toBe("ADMIN");
  });

  test("platform consoles open in the browser for the platform admin: no redirect, no 'denied', no demo claims, no tour", async ({ browser }) => {
    test.setTimeout(300_000);
    const ctx = await browser.newContext({ storageState: await platform.storageState() });
    const page = await ctx.newPage();
    const bad: string[] = [];
    for (const c of CONSOLES) {
      const path = `/dashboard/admin/${c}`;
      await page.goto(path, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(2500);
      const u = new URL(page.url());
      const body = await page.locator("body").innerText();
      if (u.pathname !== path || u.searchParams.has("denied")) bad.push(`${path}: redirected to ${u.pathname}${u.search}`);
      if (DEMO.test(body)) bad.push(`${path}: demo claim`);
      if (await page.getByRole("dialog", { name: /guided tour/i }).count()) bad.push(`${path}: tour`);
      if (/do not have access|403|forbidden/i.test(body)) bad.push(`${path}: access error text`);
      if (c === "platform") await shot(page, "R-platform-console");
    }
    expect(bad, bad.join("\n")).toEqual([]);
    // FINDING (not asserted as a pass): the Platform Operations tenant inventory reads GET /api/organizations, which the Go API
    // does not serve (404), so the console shows "No tenants in inventory" and says why. The commercial view lists the tenants.
    const orgs = await platform.get("/api/organizations");
    test.info().annotations.push({ type: "finding", description: `GET /api/organizations -> ${orgs.status()} (platform console inventory is empty)` });
    // gated legacy routes are gated for the platform admin as well
    await page.goto("/dashboard/aria");
    await expect(page.getByRole("heading", { name: /not available in the beta/i })).toBeVisible();
    await ctx.close();
  });
});

test.describe("negative cross-tenant cases (tenant admins)", () => {
  for (const who of ["adminA", "adminB"] as const) {
    test(`${who} cannot create organisations, call platform APIs or open operator consoles`, async ({ browser }) => {
      const { page, token, ctx } = await signedIn(browser, who);
      expect(token).not.toBe("");
      const c = await newClient();
      expect((await login(c, PERSONAS[who].email, PERSONA_PW)).status).toBe(200);
      const t = await post(c, "/api/admin/platform/tenants", { name: "evil", slug: `e2e-evil-${RUN}-${who}` });
      expect(t.status, JSON.stringify(t.body)).toBe(403);
      for (const ep of ["/api/admin/commercial", "/api/admin/platform", "/api/admin/leads", "/api/admin/pilot-health", "/api/admin/ops", "/api/organizations"]) {
        expect((await c.get(ep)).status(), `${who} ${ep}`).toBe(403);
      }
      // the organisation really was not created
      const inv = await (await platform.get("/api/admin/commercial")).text();
      expect(inv).not.toContain(`e2e-evil-${RUN}-${who}`);
      for (const k of CONSOLES) {
        await page.goto(`/dashboard/admin/${k}`);
        expect(page.url(), `${who} console ${k}`).toMatch(/denied=/);
      }
      await ctx.close();
    });
  }

  test("an administrator of a tenant created by the platform sees only its own tenant, and cannot create organisations", async () => {
    expect(newAdmin, "previous test created the admin").toBeTruthy();
    const c = newAdmin.client;
    const users = (await get(c, "/api/auth/users")).body.users as Array<{ email: string; tenantId?: string }>;
    expect(users.map((u) => u.email)).toEqual([NEW_ADMIN_EMAIL]);
    for (const p of Object.values(PERSONAS)) expect(users.find((u) => u.email === p.email), `sees ${p.email}`).toBeUndefined();
    expect((await post(c, "/api/admin/platform/tenants", { name: "x", slug: `e2e-evil-${RUN}-n` })).status).toBe(403);
    expect((await c.get("/api/admin/commercial")).status()).toBe(403);
    // tenant A's data is not visible to it either
    const findings = await c.get("/api/findings");
    expect([200, 403]).toContain(findings.status());
    if (findings.status() === 200) expect(JSON.stringify(await findings.json())).not.toMatch(/e2e-acme|Acme/i);
    // ...and tenant A's admin does not see the new tenant's user
    const a = await newClient();
    await login(a, PERSONAS.adminA.email, PERSONA_PW);
    const au = (await get(a, "/api/auth/users")).body.users as Array<{ email: string }>;
    expect(au.find((u) => u.email === NEW_ADMIN_EMAIL)).toBeUndefined();
  });

  test("a platform ADMIN session without the platform tenant cannot be forged by naming it: a tenant admin inviting into the platform tenant is refused", async () => {
    const a = await newClient();
    await login(a, PERSONAS.adminA.email, PERSONA_PW);
    const r = await post(a, "/api/auth/users", { email: `escalate.${RUN}@e2e.test`, name: "x", role: "ADMIN", tenantId: "tricognita-global" });
    // either refused outright, or confined to the caller's own tenant: never created in the platform tenant
    if (r.status === 201) expect(r.body.user.tenantId ?? r.body.user.tenant_id).not.toBe("tricognita-global");
    else expect([400, 403]).toContain(r.status);
  });

  test("anonymous callers get 401 on organisation creation", async () => {
    const c = await newClient();
    expect((await post(c, "/api/admin/platform/tenants", { name: "x", slug: "e2e-anon" })).status).toBe(401);
  });
});
