import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { PERSONAS, PERSONA_PW, readState } from "../support/personas";
import { NEW_PW, PLATFORM_EMAIL } from "../support/env";
import { newClient, login, post, get, enrolMfa, createSettledUser } from "../support/api";
import { totp } from "../support/totp";
import { psql } from "../support/db";

// FORCED MFA RE-ENROLMENT AND SESSION VOIDING after an MFA reset. LOCAL, synthetic users, real Go + Postgres.
//  1. a tenant ADMIN's MFA is reset by another admin  -> their existing session dies at once; a password
//     alone gets an ENROLMENT-ONLY session (no data, no admin, no other page); confirming a new authenticator
//     ends that session and sign-in then needs the new code.
//  2. the platform break-glass CLI does the same for a platform ADMIN, with an audit event.
// The enrolment page is never screenshotted (it shows the secret).
const stamp = Date.now();
const ENROL_URL = /\/dashboard\/account\/security/;

async function uiSignIn(page: Page, email: string, pw: string) {
  await page.goto("/login");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(pw);
  await page.getByRole("button", { name: "Sign in to Tricognita" }).click();
}

async function enrolInBrowser(page: Page): Promise<string> {
  await page.getByRole("button", { name: "Set up two-step sign-in" }).click();
  await expect(page.getByAltText("QR code for your authenticator app")).toBeVisible();
  await page.getByText("Can't scan?").click();
  const secret = (await page.locator("details code").innerText()).trim();
  expect(secret).toMatch(/^[A-Z2-7]{16,}$/);
  await page.getByLabel("6-digit code").fill(await totp(secret));
  await page.getByRole("button", { name: "Turn on" }).click();
  return secret;
}

test.describe.serial("tenant ADMIN: administrator reset -> sessions void -> forced enrolment", () => {
  const email = `forced.${stamp}@acme.e2e.test`;
  let userId = "";
  let oldSecret = "";
  let newSecret = "";
  let before: Awaited<ReturnType<typeof newClient>>;
  let confined: Awaited<ReturnType<typeof newClient>>;

  test("setup: an ADMIN with MFA, signed in with a code (this is the pre-reset session)", async () => {
    const admin = await newClient();
    await login(admin, PERSONAS.adminA.email, PERSONA_PW);
    const u = await createSettledUser(admin, { name: `Forced ${stamp}`, email, role: "ADMIN", password: NEW_PW });
    userId = u.id;
    oldSecret = await enrolMfa(u.client);
    before = await newClient();
    const r = await login(before, email, NEW_PW, oldSecret);
    expect(r.status).toBe(200);
    expect(r.body.mfa_enrol_required).toBeUndefined();
    expect((await get(before, "/api/auth/me")).status).toBe(200);
    expect((await get(before, "/api/auth/users")).status, "an MFA-verified ADMIN session works before the reset").toBe(200);
  });

  test("another admin resets the MFA; the pre-reset session is dead in the Go API and at the edge", async () => {
    const admin = await newClient();
    await login(admin, PERSONAS.adminA.email, PERSONA_PW);
    const r = await post(admin, "/api/auth/admin-reset-mfa", { userId, confirm: email });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    // /me first: it says "session_revoked" whichever layer answers. The edge caches the account's liveness for 2 s
    // (lib/session-live.ts); inside that window the middleware passes and the /me route's own fresh lookup refuses,
    // after it the middleware refuses. Either way the answer clears the cookies. (Asking a data route first made the
    // reason depend on that window: a refused data call had already cleared the cookie, so /me had nothing to name.)
    const me = await get(before, "/api/auth/me");
    expect(me.status).toBe(401);
    expect(me.body.reason, JSON.stringify(me.body)).toBe("session_revoked");
    // The old cookie then reaches no data. The Go API's own refusal of the pre-reset token is proven
    // deterministically, bypassing the edge, in 32b-revocation-layers.spec.ts.
    const data = await before.get("/api/controls");
    expect([401, 403], `pre-reset session on a data route -> ${data.status()}`).toContain(data.status());
  });

  test("password alone now yields an ENROLMENT-ONLY session: no data, no admin, no other API", async () => {
    confined = await newClient();
    const r = await post(confined, "/api/auth/login", { email, password: NEW_PW });
    expect(r.status).toBe(200);
    expect(r.body.mfa_required).toBeUndefined();
    expect(r.body.mfa_enrol_required).toBe(true);
    const me = await get(confined, "/api/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.mfaEnrolRequired).toBe(true);
    expect(me.body.mfaEnabled).toBe(false);
    for (const ep of ["/api/controls", "/api/auth/users", "/api/findings", "/api/audit-trail"]) {
      const x = await confined.get(ep);
      expect(x.status(), `${ep} must be refused for an enrolment-only session`).toBe(403);
      expect(((await x.json().catch(() => ({}))) as { error?: string }).error).toBe("mfa_enrolment_required");
    }
    expect((await post(confined, "/api/auth/admin-reset-mfa", { userId, confirm: email })).status).toBe(403);
    // the enrolment endpoint itself is open to it
    expect((await get(confined, "/api/auth/mfa")).status).toBe(200);
  });

  test("browser: every page redirects to Account security, which says why (browser)", async ({ page }) => {
    await uiSignIn(page, email, NEW_PW);
    await page.waitForURL(ENROL_URL);
    for (const p of ["/dashboard/overview", "/dashboard/admin/users", "/dashboard/findings"]) {
      await page.goto(p);
      await page.waitForURL(ENROL_URL);
    }
    await expect(page.getByRole("status").filter({ hasText: /two-step sign-in was reset/i })).toBeVisible();
  });

  test("browser: confirming a new authenticator ends that session; sign-in then needs the NEW code (browser)", async ({ page }) => {
    await uiSignIn(page, email, NEW_PW);
    await page.waitForURL(ENROL_URL);
    newSecret = await enrolInBrowser(page);
    expect(newSecret).not.toBe(oldSecret);
    await page.waitForURL(/\/login/);
    // the enrolment-only session cannot be used any more
    await page.goto("/dashboard/overview");
    await page.waitForURL(/\/login/);
    // password alone no longer signs in; the lost authenticator is refused; the new one works
    await uiSignIn(page, email, NEW_PW);
    await expect(page.locator("#mfaCode")).toBeVisible();
    await page.locator("#mfaCode").fill(await totp(oldSecret));
    await page.getByRole("button", { name: "Verify" }).click();
    await expect(page.locator("form [role=alert]")).toBeVisible();
    await page.locator("#mfaCode").fill(await totp(newSecret));
    await page.getByRole("button", { name: "Verify" }).click();
    await page.waitForURL(/\/dashboard\/overview/);
  });

  test("the old enrolment-only cookie is dead after enrolment; a normal MFA session has full access", async () => {
    expect((await get(confined, "/api/auth/me")).status, "the enrolment-only session was revoked server-side").toBe(401);
    const c = await newClient();
    const r = await login(c, email, NEW_PW, newSecret);
    expect(r.status).toBe(200);
    expect(r.body.mfa_enrol_required).toBeUndefined();
    expect((await get(c, "/api/auth/users")).status).toBe(200);
  });

  test("clean-up", async () => {
    const admin = await newClient();
    await login(admin, PERSONAS.adminA.email, PERSONA_PW);
    expect([200, 204]).toContain((await admin.delete(`/api/auth/users/${userId}`)).status());
  });
});

test.describe.serial("platform ADMIN: break-glass CLI -> sessions void -> forced enrolment -> audit", () => {
  const email = `breakglass.${stamp}@platform.e2e.test`;
  let userId = "";
  let oldSecret = "";
  let before: Awaited<ReturnType<typeof newClient>>;
  let platform: Awaited<ReturnType<typeof newClient>>;

  test("setup: a SECOND platform ADMIN with MFA (the bootstrap platform admin is left alone)", async () => {
    const st = readState();
    platform = await newClient();
    const pr = await login(platform, PLATFORM_EMAIL, PERSONA_PW, st.platformMfaSecret);
    expect(pr.status).toBe(200);
    const u = await createSettledUser(platform, { name: `Break Glass ${stamp}`, email, role: "ADMIN", password: NEW_PW });
    userId = u.id;
    oldSecret = await enrolMfa(u.client);
    before = await newClient();
    expect((await login(before, email, NEW_PW, oldSecret)).status).toBe(200);
    expect((await get(before, "/api/admin/platform")).status, "platform consoles open to the MFA-verified platform admin").toBe(200);
  });

  test("the CLI refuses without the matching confirmation, and resets with it", async () => {
    const bin = path.join(process.env["E2E_STACK_DIR"]!, "tri-api");
    const cliEnv = {
      PATH: process.env["PATH"]!,
      DATABASE_URL: process.env["E2E_DB_APP_URL"]!,
      SENTINEL_JIT_SECRET: process.env["SENTINEL_JIT_SECRET"]!,
      INTERNAL_SERVICE_KEY: process.env["INTERNAL_SERVICE_KEY"]!,
      ADMIN_API_KEY: process.env["ADMIN_API_KEY"]!,
      RLS_ENFORCE: "true",
      MIGRATE_ON_BOOT: "false",
      REDIS_FAIL_OPEN: "true",
      RESET_ADMIN_MFA_EMAIL: email,
    };
    expect(() => execFileSync(bin, ["-reset-admin-mfa"], { env: { ...cliEnv, RESET_ADMIN_MFA_CONFIRM: "someone-else@e2e.test" }, stdio: "pipe" })).toThrow();
    expect((await get(before, "/api/auth/me")).status, "a refused command changed nothing").toBe(200);
    const out = execFileSync(bin, ["-reset-admin-mfa"], { env: { ...cliEnv, RESET_ADMIN_MFA_CONFIRM: email }, stdio: "pipe", encoding: "utf8" });
    expect(out).toMatch(/MFA cleared/);
    const audited = psql(`select count(*) from audit_logs where action='identity.mfa.break_glass_reset' and resource='identity/${userId}'`);
    expect(Number(audited), "the break-glass reset is in the audit chain").toBe(1);
  });

  test("the pre-reset session is void; a password alone reaches nothing but enrolment", async () => {
    const me = await get(before, "/api/auth/me");
    expect(me.status).toBe(401);
    expect(me.body.reason).toBe("session_revoked");
    const c = await newClient();
    const r = await post(c, "/api/auth/login", { email, password: NEW_PW });
    expect(r.status).toBe(200);
    expect(r.body.mfa_enrol_required).toBe(true);
    for (const ep of ["/api/admin/platform", "/api/admin/commercial", "/api/auth/users", "/api/controls"]) {
      const x = await c.get(ep);
      expect(x.status(), `${ep} must be refused: a password alone is not platform-admin access`).toBe(403);
    }
    // enrol through the real endpoints; the confined session ends
    const secret = await enrolMfa(c);
    expect((await get(c, "/api/auth/me")).status).toBe(401);
    // sign-in now needs a code
    const p = await newClient();
    expect((await post(p, "/api/auth/login", { email, password: NEW_PW })).body.mfa_required).toBe(true);
    const ok = await login(p, email, NEW_PW, secret);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await get(p, "/api/admin/platform")).status).toBe(200);
  });

  test("clean-up", async () => {
    expect([200, 204]).toContain((await platform.delete(`/api/auth/users/${userId}`)).status());
  });
});
