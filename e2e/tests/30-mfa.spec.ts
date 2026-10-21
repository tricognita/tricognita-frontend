import { test, expect, type Page } from "@playwright/test";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { NEW_PW } from "../support/env";
import { newClient, login, post, createSettledUser } from "../support/api";
import { totp, wrongCode } from "../support/totp";
import { shot } from "../support/browser";

// Matrix A2 (MFA challenge at sign-in) + A3 (MFA enrolment from the product dashboard). LOCAL, synthetic user.
// Not shot: the enrolment page (shows the TOTP secret).
const stamp = Date.now();
const user = { name: `Mfa User ${stamp}`, email: `mfa.${stamp}@acme.e2e.test`, role: "SECOPS" };
let secret = "";

async function uiSignIn(page: Page, email: string, pw: string) {
  await page.goto("/login");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(pw);
  await page.getByRole("button", { name: "Sign in to Tricognita" }).click();
}

test.describe.serial("A3 enrolment -> A2 challenge -> disable", () => {
  test.beforeAll(async () => {
    const admin = await newClient();
    await login(admin, PERSONAS.adminA.email, PERSONA_PW);
    await createSettledUser(admin, { ...user, password: NEW_PW });
  });

  test("enrol from the product dashboard: a wrong code is refused, the right code turns it on", async ({ page }) => {
    await uiSignIn(page, user.email, NEW_PW);
    await page.waitForURL(/\/dashboard\/overview/);
    await page.getByRole("link", { name: "Account security" }).click();
    await page.waitForURL(/\/dashboard\/account\/security/);
    await expect(page.getByText("Two-step sign-in").first()).toBeVisible();
    await expect(page.getByText("Off", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Set up two-step sign-in" }).click();
    await expect(page.getByAltText("QR code for your authenticator app")).toBeVisible();
    await page.getByText("Can't scan?").click();
    secret = (await page.locator("details code").innerText()).trim();
    expect(secret).toMatch(/^[A-Z2-7]{16,}$/);

    await page.getByLabel("6-digit code").fill(wrongCode(secret));
    await page.getByRole("button", { name: "Turn on" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /not accepted/i })).toBeVisible();
    await expect(page.getByText("On", { exact: true })).toHaveCount(0);

    await page.getByLabel("6-digit code").fill(await totp(secret));
    await page.getByRole("button", { name: "Turn on" }).click();
    await expect(page.getByRole("status").filter({ hasText: /Two-step sign-in is on/i })).toBeVisible();
    await expect(page.getByText("On", { exact: true })).toBeVisible();
  });

  test("after enrolment, sign-in asks for a code: wrong code refused, right code accepted", async ({ page }) => {
    await uiSignIn(page, user.email, NEW_PW);
    await expect(page.locator("#mfaCode")).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
    await page.locator("#mfaCode").fill(wrongCode(secret));
    await page.getByRole("button", { name: "Verify" }).click();
    await expect(page.locator("form [role=alert]")).toBeVisible();
    await expect(page).toHaveURL(/\/login/);
    await page.locator("#mfaCode").fill(await totp(secret));
    await page.getByRole("button", { name: "Verify" }).click();
    await page.waitForURL(/\/dashboard\/overview/);
    await shot(page, "A2-signed-in-with-mfa-overview");
  });

  test("a code that was already used is refused (replay)", async () => {
    const used = await totp(secret, { fresh: false }); // same 30s step as the sign-in above
    const c = await newClient();
    const r = await post(c, "/api/auth/login", { email: user.email, password: NEW_PW, mfaCode: used });
    expect(r.status).toBe(401);
  });

  test("password alone never opens a session for an MFA account", async () => {
    const c = await newClient();
    const r = await post(c, "/api/auth/login", { email: user.email, password: NEW_PW });
    expect(r.body.mfa_required).toBe(true);
    expect((await c.get("/api/auth/me")).status()).toBe(401);
  });

  test("turn it off with a current code; sign-in no longer asks", async ({ page }) => {
    await uiSignIn(page, user.email, NEW_PW);
    await page.locator("#mfaCode").fill(await totp(secret));
    await page.getByRole("button", { name: "Verify" }).click();
    await page.waitForURL(/\/dashboard\/overview/);
    await page.goto("/dashboard/account/security");
    await expect(page.getByText("On", { exact: true })).toBeVisible();
    await page.getByLabel("Current 6-digit code").fill(wrongCode(secret));
    await page.getByRole("button", { name: "Turn off two-step sign-in" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /not accepted/i })).toBeVisible();
    await page.getByLabel("Current 6-digit code").fill(await totp(secret));
    await page.getByRole("button", { name: "Turn off two-step sign-in" }).click();
    await expect(page.getByText("Off", { exact: true })).toBeVisible();
    const c = await newClient();
    const r = await post(c, "/api/auth/login", { email: user.email, password: NEW_PW });
    expect(r.status).toBe(200);
    expect(r.body.mfa_required).toBeUndefined();
  });

  test("clean-up: remove the MFA test user", async () => {
    const admin = await newClient();
    await login(admin, PERSONAS.adminA.email, PERSONA_PW);
    const list = await (await admin.get("/api/auth/users")).json();
    const id = list.users.find((u: any) => u.email === user.email)?.id;
    expect([200, 204]).toContain((await admin.delete(`/api/auth/users/${id}`)).status());
  });
});
