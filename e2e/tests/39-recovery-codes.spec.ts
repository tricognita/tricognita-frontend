import { test, expect, request, type Page } from "@playwright/test";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { NEW_PW, API, INTERNAL_KEY } from "../support/env";
import { newClient, login, post, get, createSettledUser, enrolMfa } from "../support/api";
import { totp } from "../support/totp";
import { psql } from "../support/db";

// RC-3 P0-4: MFA recovery codes through the real browser, BFF and Go API. LOCAL, synthetic users. The code list itself is
// never screenshotted. Journey: enrol -> generate -> session ends -> recover with one code -> reuse refused -> parallel
// spend-once -> lockout -> regenerate invalidates the old set.
const stamp = Date.now();
const user = { name: `Recovery User ${stamp}`, email: `rec.${stamp}@acme.e2e.test`, role: "SECOPS" };
const locked = { name: `Lockout User ${stamp}`, email: `lock.${stamp}@acme.e2e.test`, role: "SECOPS" };
let secret = "";
let lockedSecret = "";
let codes: string[] = [];

async function uiPassword(page: Page, email: string, pw: string) {
  await page.goto("/login");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(pw);
  await page.getByRole("button", { name: "Sign in to Tricognita" }).click();
}

test.describe.serial("recovery codes", () => {
  test.beforeAll(async () => {
    const admin = await newClient();
    await login(admin, PERSONAS.adminA.email, PERSONA_PW);
    await createSettledUser(admin, { ...user, password: NEW_PW });
    const { client } = await createSettledUser(admin, { ...locked, password: NEW_PW });
    const lc = client;
    lockedSecret = await enrolMfa(lc);
    const c = await newClient();
    const s = await login(c, user.email, NEW_PW);
    expect(s.status).toBe(200);
    secret = await enrolMfa(c);
  });

  test("generate: needs a current authenticator code, shows ten codes once, requires acknowledgement, keeps nothing in browser storage", async ({ page }) => {
    await uiPassword(page, user.email, NEW_PW);
    await page.locator("#mfaCode").fill(await totp(secret));
    await page.getByRole("button", { name: "Verify" }).click();
    await page.waitForURL(/\/dashboard\/overview/);
    await page.goto("/dashboard/account/security");
    await expect(page.getByRole("heading", { name: "Recovery codes" })).toBeVisible();
    await expect(page.getByText("0 unused")).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: /no recovery codes/i })).toBeVisible();

    await page.getByLabel("Code from your authenticator, to make recovery codes").fill("000000");
    await page.getByRole("button", { name: "Make recovery codes" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /not accepted/i })).toBeVisible();
    await expect(page.getByRole("list", { name: "Recovery codes" })).toHaveCount(0);

    await page.getByLabel("Code from your authenticator, to make recovery codes").fill(await totp(secret));
    await page.getByRole("button", { name: "Make recovery codes" }).click();
    const list = page.getByRole("list", { name: "Recovery codes" });
    await expect(list).toBeVisible();
    codes = (await list.getByRole("listitem").allInnerTexts()).map((s) => s.trim());
    expect(codes).toHaveLength(10);
    for (const c of codes) expect(c).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(new Set(codes).size).toBe(10);

    // Never persisted by the browser.
    const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie, location.href]));
    for (const c of codes) expect(stored).not.toContain(c);

    const cont = page.getByRole("button", { name: "Continue to sign in" });
    await expect(cont).toBeDisabled();
    await page.getByLabel(/I have saved these codes/).check();
    await expect(cont).toBeEnabled();
    await cont.click();
    await page.waitForURL(/\/login\?mfa=recovery/);
    await expect(page.getByRole("status").filter({ hasText: /signed out everywhere/i })).toBeVisible();
    // The browser went back to a signed-out state: the dashboard is not reachable.
    const r = await page.request.get("/api/auth/me");
    expect(r.status()).toBe(401);
  });

  test("recover access with one code; it lands on Account security with nine left", async ({ page }) => {
    await uiPassword(page, user.email, NEW_PW);
    await expect(page.locator("#mfaCode")).toBeVisible();
    await page.getByRole("button", { name: "Lost your phone? Use a recovery code" }).click();
    await page.locator("#recoveryCode").fill("not-a-code");
    await expect(page.getByRole("button", { name: "Verify" })).toBeDisabled();
    await page.locator("#recoveryCode").fill(codes[0].toLowerCase().replace(/-/g, ""));
    await expect(page.locator("#recoveryCode")).toHaveValue(codes[0]); // formatted as typed
    await page.getByRole("button", { name: "Verify" }).click();
    await page.waitForURL(/\/dashboard\/account\/security/);
    const st = await page.request.get("/api/auth/mfa/recovery");
    expect(st.status(), await st.text()).toBe(200);
    await expect(page.getByText("9 unused")).toBeVisible();
  });

  test("a spent code is refused with the same generic message as a wrong authenticator code", async () => {
    const c = await newClient();
    const r = await post(c, "/api/auth/login", { email: user.email, password: NEW_PW, recoveryCode: codes[0] });
    expect(r.status).toBe(401);
    expect(r.body.error).toBe("invalid_mfa_code");
    expect((await c.get("/api/auth/me")).status()).toBe(401);
  });

  test("two parallel sign-ins with the same unspent code: exactly one succeeds", async () => {
    const attempts = await Promise.all([1, 2, 3, 4].map(async () => {
      const c = await newClient();
      return post(c, "/api/auth/login", { email: user.email, password: NEW_PW, recoveryCode: codes[1] });
    }));
    expect(attempts.filter((a) => a.status === 200)).toHaveLength(1);
    expect(attempts.filter((a) => a.status !== 200).every((a) => a.status === 401 || a.status === 429)).toBe(true);
  });

  test("five wrong codes lock recovery at the API: a valid code is then refused with 429 recovery_locked, and the lock is recorded", async () => {
    // Direct to Go with the service key, so the BFF's own limiter does not stand in front of the API's lockout.
    const c = await newClient();
    expect((await login(c, locked.email, NEW_PW, lockedSecret)).status).toBe(200);
    const gen = await post(c, "/api/auth/mfa/recovery", { code: await totp(lockedSecret) });
    expect(gen.status).toBe(200);
    const good = (gen.body.codes as string[])[0];
    const go = await request.newContext({ baseURL: API, extraHTTPHeaders: { Authorization: `Internal ${INTERNAL_KEY}`, "X-Real-IP": "203.0.113.251" } });
    const verify = (rc: string) => go.post("/api/internal/auth/verify", { data: { email: locked.email, password: NEW_PW, recovery_code: rc } });
    for (let i = 0; i < 5; i++) expect((await verify("ZZZZ-ZZZZ-ZZZZ")).status()).toBe(401);
    const refused = await verify(good);
    expect(refused.status()).toBe(429);
    expect(((await refused.json()) as { error: string }).error).toBe("recovery_locked");
    expect(psql(`select mfa_recovery_locked_until is not null from users where lower(email)=lower('${locked.email}')`)).toBe("t");
    await go.dispose();
  });

  test("regenerate: the old set stops working, the new set works, and every session ends", async () => {
    const c = await newClient();
    const l = await login(c, user.email, NEW_PW, secret);
    expect(l.status).toBe(200);
    const other = await newClient();
    expect((await login(other, user.email, NEW_PW, secret)).status).toBe(200);
    const st = await get(c, "/api/auth/mfa/recovery");
    expect(st.body.remaining).toBe(8);
    const bad = await post(c, "/api/auth/mfa/recovery", { code: "000000" });
    expect(bad.status).toBe(400);
    const gen = await post(c, "/api/auth/mfa/recovery", { code: await totp(secret) });
    expect(gen.status).toBe(200);
    const fresh = gen.body.codes as string[];
    expect(fresh).toHaveLength(10);
    expect(fresh.some((x) => codes.includes(x))).toBe(false);
    // all other sessions are void, including this one
    expect((await c.get("/api/auth/me")).status()).toBe(401);
    expect((await other.get("/api/auth/me")).status()).toBe(401);
    const oldTry = await post(await newClient(), "/api/auth/login", { email: user.email, password: NEW_PW, recoveryCode: codes[2] });
    expect(oldTry.status).toBe(401);
    const newTry = await post(await newClient(), "/api/auth/login", { email: user.email, password: NEW_PW, recoveryCode: fresh[0] });
    expect(newTry.status).toBe(200);
  });

  test("an administrator MFA reset deletes the recovery codes", async () => {
    const admin = await newClient();
    await login(admin, PERSONAS.adminA.email, PERSONA_PW);
    const id = psql(`select id from users where lower(email)=lower('${user.email}')`);
    expect(Number(psql(`select count(*) from mfa_recovery_codes where user_id='${id}'`))).toBeGreaterThan(0);
    const r = await post(admin, "/api/auth/admin-reset-mfa", { userId: id, confirm: user.email });
    expect(r.status).toBe(200);
    expect(psql(`select count(*) from mfa_recovery_codes where user_id='${id}'`)).toBe("0");
  });
});
