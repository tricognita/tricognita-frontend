import { test, expect, type Page } from "@playwright/test";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { NEW_PW } from "../support/env";
import { newClient, login, post, enrolMfa, createSettledUser } from "../support/api";
import { totp, wrongCode } from "../support/totp";
import { signedIn, shot } from "../support/browser";

// MFA RECOVERY in a real browser: a user loses the authenticator -> a tenant ADMIN resets MFA from the Users
// screen (typed-email confirmation) -> the old authenticator is dead -> the user signs in with the password,
// enrols a NEW authenticator in the product UI -> sign-in asks for the new code only. LOCAL, synthetic user,
// real Go + Postgres identity store. The enrolment page is never screenshotted (it shows the secret).
const stamp = Date.now();
const user = { name: `Recovery User ${stamp}`, email: `recovery.${stamp}@acme.e2e.test`, role: "SECOPS" };
let oldSecret = "";
let newSecret = "";
let userId = "";

async function uiSignIn(page: Page, email: string, pw: string) {
  await page.goto("/login");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(pw);
  await page.getByRole("button", { name: "Sign in to Tricognita" }).click();
}

test.describe.serial("admin MFA reset -> password sign-in -> re-enrol", () => {
  test.beforeAll(async () => {
    const admin = await newClient();
    await login(admin, PERSONAS.adminA.email, PERSONA_PW);
    const u = await createSettledUser(admin, { ...user, password: NEW_PW });
    userId = u.id;
    oldSecret = await enrolMfa(u.client); // the user's authenticator, which they then "lose"
  });

  test("precondition: password alone is not enough while MFA is on", async () => {
    const c = await newClient();
    const r = await post(c, "/api/auth/login", { email: user.email, password: NEW_PW });
    expect(r.body.mfa_required).toBe(true);
    expect((await c.get("/api/auth/me")).status()).toBe(401);
  });

  test("a wrong confirmation phrase does not reset; the exact email does (browser)", async ({ browser }) => {
    const { ctx, page } = await signedIn(browser, "adminA");
    await page.goto("/dashboard/admin/users");
    const card = page
      .locator("div")
      .filter({ has: page.getByText(user.email, { exact: true }) })
      .filter({ has: page.getByRole("button", { name: "Reset MFA" }) })
      .last();
    await expect(card.getByText("MFA on", { exact: true })).toBeVisible();
    await card.getByRole("button", { name: "Reset MFA" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible();
    const confirm = dialog.getByRole("button", { name: "Remove authenticator" });
    await dialog.locator("input").fill("not-the-email");
    await expect(confirm).toBeDisabled();
    await dialog.locator("input").fill(user.email);
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(page.getByRole("status").filter({ hasText: /Authenticator removed/i })).toBeVisible();
    // the Reset MFA button disappears once MFA is off, so re-locate the card by e-mail + badge
    const after = page.locator("div").filter({ has: page.getByText(user.email, { exact: true }) }).filter({ hasText: /MFA (on|off)/ }).last();
    await expect(after.getByText("MFA off", { exact: true })).toBeVisible();
    await expect(after.getByRole("button", { name: "Reset MFA" })).toHaveCount(0);
    await shot(page, "RI-mfa-admin-reset-users-screen");
    await ctx.close();
  });

  test("the lost authenticator is dead: password alone signs in, no challenge", async () => {
    const c = await newClient();
    const r = await post(c, "/api/auth/login", { email: user.email, password: NEW_PW });
    expect(r.status).toBe(200);
    expect(r.body.mfa_required).toBeUndefined();
    expect((await c.get("/api/auth/me")).status()).toBe(200);
  });

  test("the user re-enrols a NEW authenticator in the product UI (browser)", async ({ page }) => {
    await uiSignIn(page, user.email, NEW_PW);
    await page.waitForURL(/\/dashboard\/overview/);
    await page.getByRole("link", { name: "Account security" }).click();
    await page.waitForURL(/\/dashboard\/account\/security/);
    await expect(page.getByText("Off", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Set up two-step sign-in" }).click();
    await expect(page.getByAltText("QR code for your authenticator app")).toBeVisible();
    await page.getByText("Can't scan?").click();
    newSecret = (await page.locator("details code").innerText()).trim();
    expect(newSecret).toMatch(/^[A-Z2-7]{16,}$/);
    expect(newSecret).not.toBe(oldSecret);
    await page.getByLabel("6-digit code").fill(await totp(newSecret));
    await page.getByRole("button", { name: "Turn on" }).click();
    await expect(page.getByRole("status").filter({ hasText: /Two-step sign-in is on/i })).toBeVisible();
    await expect(page.getByText("On", { exact: true })).toBeVisible();
  });

  test("sign-in now asks for a code: the OLD authenticator is refused, the NEW one is accepted (browser)", async ({ page }) => {
    await uiSignIn(page, user.email, NEW_PW);
    await expect(page.locator("#mfaCode")).toBeVisible();
    await page.locator("#mfaCode").fill(await totp(oldSecret));
    await page.getByRole("button", { name: "Verify" }).click();
    await expect(page.locator("form [role=alert]")).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
    await page.locator("#mfaCode").fill(await totp(newSecret));
    await page.getByRole("button", { name: "Verify" }).click();
    await page.waitForURL(/\/dashboard\/overview/);
    await shot(page, "RI-mfa-recovery-signed-in-with-new-authenticator");
  });

  test("clean-up: remove the recovery test user", async () => {
    const admin = await newClient();
    await login(admin, PERSONAS.adminA.email, PERSONA_PW);
    expect([200, 204]).toContain((await admin.delete(`/api/auth/users/${userId}`)).status());
    void wrongCode;
  });
});
