import { test, expect, request } from "@playwright/test";
import { BASE } from "../support/env";
import { PERSONAS, PERSONA_PW, mfaSecretFor } from "../support/personas";
import { newClient, login, get } from "../support/api";
import { shot } from "../support/browser";
import { totp } from "../support/totp";

// Matrix A1 (sign-in, session, sign-out). LOCAL: disposable Postgres + Go API + Next dev. Not a hosted result.
const A = PERSONAS.adminA;

async function signInUi(page: import("@playwright/test").Page, email: string, pw: string) {
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(pw);
  await page.getByRole("button", { name: "Sign in to Tricognita" }).click();
  const secret = mfaSecretFor(email);
  if (secret) {
    const mfa = page.locator("#mfaCode");
    if (await mfa.waitFor({ state: "visible", timeout: 5000 }).then(() => true, () => false)) {
      await mfa.fill(await totp(secret));
      await page.getByRole("button", { name: "Verify" }).click();
    }
  }
}

test.describe("A1 sign-in / session / sign-out", () => {
  test("sign in through the form, land on the product Overview, sign out through the UI", async ({ page }) => {
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
    await shot(page, "A1-login-page");
    await signInUi(page, A.email, PERSONA_PW);
    await page.waitForURL(/\/dashboard\/overview/);
    await expect(page.getByText(A.email).first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();
    await shot(page, "A1-overview-after-sign-in");
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL((u) => !u.pathname.startsWith("/dashboard"));
    await page.goto("/dashboard/overview");
    await expect(page).toHaveURL(/\/login\?next=/);
  });

  test("a wrong password and an unknown account get the same message (no account enumeration)", async ({ page }) => {
    await page.goto("/login");
    await signInUi(page, A.email, "not-the-password-12345");
    const known = (await page.locator("form [role=alert]").first().innerText()).trim();
    await page.goto("/login");
    await signInUi(page, "nobody.here@acme.e2e.test", "not-the-password-12345");
    const unknown = (await page.locator("form [role=alert]").first().innerText()).trim();
    expect(known.length).toBeGreaterThan(5);
    expect(unknown).toBe(known);
    await expect(page).toHaveURL(/\/login/);
  });

  test("deep link: after signing in the user returns to the page they asked for", async ({ page }) => {
    await page.goto("/dashboard/controls");
    await expect(page).toHaveURL(/\/login\?next=%2Fdashboard%2Fcontrols/);
    await signInUi(page, A.email, PERSONA_PW);
    await page.waitForURL(/\/dashboard\/controls/);
  });

  test("an open redirect through ?next= is refused", async ({ page }) => {
    await page.goto("/login?next=//evil.example/steal");
    await signInUi(page, A.email, PERSONA_PW);
    await page.waitForURL(/\/dashboard/);
    expect(new URL(page.url()).origin).toBe(new URL(BASE).origin);
  });

  test("a captured session cookie stops working after sign-out (server-side revocation)", async () => {
    const c = await newClient();
    await login(c, A.email, PERSONA_PW);
    const cookie = (await c.storageState()).cookies.find((x) => x.name === "trico_session")!;
    expect((await get(c, "/api/auth/me")).status).toBe(200);
    await c.post("/api/auth/logout", { data: {} });
    const replay = await request.newContext({ baseURL: BASE, extraHTTPHeaders: { Cookie: `trico_session=${cookie.value}` } });
    const r = await replay.get("/api/auth/me");
    expect(r.status(), "old token must be refused after logout").toBe(401);
  });

  test("an anonymous visitor gets 401 from the data API and a redirect from the dashboard", async () => {
    const anon = await request.newContext({ baseURL: BASE, maxRedirects: 0 });
    for (const p of ["/api/controls", "/api/findings", "/api/auth/users", "/api/cloud-accounts"]) {
      expect((await anon.get(p)).status(), p).toBe(401);
    }
    const d = await anon.get("/dashboard/overview");
    expect([301, 302, 303, 307, 308]).toContain(d.status());
    expect(d.headers()["location"]).toContain("/login");
  });
});
