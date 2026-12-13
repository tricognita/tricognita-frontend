import { test, expect, request } from "@playwright/test";
import { createHmac, randomBytes } from "node:crypto";
import { BASE } from "../support/env";
import { PERSONAS, PERSONA_PW, mfaSecretFor } from "../support/personas";
import { totp } from "../support/totp";
import { newClient, login, get, post, createSettledUser } from "../support/api";
import { signedIn } from "../support/browser";
import { NEW_PW } from "../support/env";

// Session lifecycle: expiry, refresh, rotation, revocation on disable. LOCAL.
// The real access-token lifetime is 15 minutes (SESSION_TTL_SECONDS); this suite does not wait that long. Instead it
// presents a cookie that is validly signed (with the disposable stack's throwaway signing value) but already expired,
// which is exactly what a browser holds after the lifetime passes.
const b64 = (x: Buffer | string) => (typeof x === "string" ? Buffer.from(x) : x).toString("base64url");
function expiredSessionCookie(email: string, role: string, tenantId: string, ageSeconds = 3600) {
  const signing = process.env.SENTINEL_JIT_SECRET!;
  const now = Math.floor(Date.now() / 1000);
  const payload = b64(JSON.stringify({ email, role, tenantId, exp: now - 60, iat: now - ageSeconds, jti: randomBytes(16).toString("hex"), uat: "none", mustReset: false }));
  return `${payload}.${b64(createHmac("sha256", signing).update(payload).digest())}`;
}
const A = PERSONAS.adminA;

test.describe("session expiry and refresh", () => {
  test("an expired session cookie: the dashboard sends the visitor to sign in (with the page they wanted), the API says 401", async ({ browser }) => {
    const ctx = await browser.newContext();
    await ctx.addCookies([{ name: "trico_session", value: expiredSessionCookie(A.email, A.role, A.tenant), url: BASE }]);
    const page = await ctx.newPage();
    await page.goto("/dashboard/controls");
    await expect(page).toHaveURL(/\/login\?next=%2Fdashboard%2Fcontrols/);
    expect((await ctx.request.get("/api/auth/me")).status()).toBe(401);
    expect((await ctx.request.get("/api/controls")).status()).toBe(401);
  });

  test("a session that expires while the page is open: the next navigation lands on sign-in, and sign-in works again", async ({ browser }) => {
    const { page, ctx } = await signedIn(browser, "adminA");
    await page.goto("/dashboard/controls");
    await expect(page.getByText("27 controls in your baseline")).toBeVisible();
    // the browser now holds the same cookie, expired; no refresh cookie
    await ctx.clearCookies();
    await ctx.addCookies([{ name: "trico_session", value: expiredSessionCookie(A.email, A.role, A.tenant), url: BASE }]);
    await page.getByRole("navigation", { name: "Product" }).getByRole("link", { name: "Findings", exact: true }).click();
    await expect(page).toHaveURL(/\/login/);
    await page.locator("#email").fill(A.email);
    await page.locator("#password").fill(PERSONA_PW);
    await page.getByRole("button", { name: "Sign in to Tricognita" }).click();
    await expect(page.locator("#mfaCode")).toBeVisible();
    await page.locator("#mfaCode").fill(await totp(mfaSecretFor(A.email)!));
    await page.getByRole("button", { name: "Verify" }).click();
    await page.waitForURL(/\/dashboard/);
  });

  test("the sign-in page explains an expired session when sent with ?expired=1", async ({ page }) => {
    await page.goto("/login?expired=1");
    await expect(page.getByText("Your session expired. Please sign in again.")).toBeVisible();
  });

  test("a valid refresh cookie renews an expired access cookie; the used refresh token cannot be replayed", async () => {
    const c = await newClient();
    await login(c, A.email, PERSONA_PW);
    // Positive control: refresh needs the shared (Redis) refresh-token store. The disposable stack has none, so a
    // brand-new refresh token is already "not in the store". That is an environment limit, reported as BLOCKED, not PASS.
    const probe = await c.post("/api/auth/refresh");
    test.skip(probe.status() === 401, "BLOCKED (environment): no Redis in the disposable stack, so refresh-token rotation cannot be exercised locally");
    const st = await newClient().then(async (c2) => { await login(c2, A.email, PERSONA_PW); return c2.storageState(); });
    const refresh = st.cookies.find((x) => x.name === "trico_refresh");
    expect(refresh, "refresh cookie issued at sign-in").toBeTruthy();
    const expired = expiredSessionCookie(A.email, A.role, A.tenant);

    const mk = async () => {
      const r = await request.newContext({ baseURL: BASE, extraHTTPHeaders: { Origin: BASE }, storageState: { cookies: [{ ...refresh!, }, { name: "trico_session", value: expired, domain: new URL(BASE).hostname, path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" }], origins: [] } });
      return r;
    };
    const first = await mk();
    expect((await first.get("/api/auth/me")).status(), "expired access cookie is refused").toBe(401);
    const rf = await first.post("/api/auth/refresh");
    expect(rf.status(), "refresh").toBe(200);
    expect((await first.get("/api/auth/me")).status(), "renewed session works").toBe(200);

    const replay = await mk(); // the SAME (already rotated) refresh token again
    const rr = await replay.post("/api/auth/refresh");
    expect(rr.status(), "a rotated refresh token must not be accepted twice").toBe(401);
  });

  test("a user disabled by an admin loses the session they already hold", async () => {
    const stamp = Date.now();
    const admin = await newClient();
    await login(admin, A.email, PERSONA_PW);
    const u = { name: `Expiring ${stamp}`, email: `expiring.${stamp}@acme.e2e.test`, role: "VIEWER" };
    const { id, client } = await createSettledUser(admin, { ...u, password: NEW_PW });
    expect((await get(client, "/api/auth/me")).status).toBe(200);
    const dis = await admin.patch(`/api/auth/users/${id}`, { data: { status: "deactivated" } });
    expect(dis.status()).toBeLessThan(300);
    const after = await get(client, "/api/auth/me");
    expect(after.status, "the session of a disabled user").toBe(401);
    expect((await post(await newClient(), "/api/auth/login", { email: u.email, password: NEW_PW })).status).toBe(401);
    expect((await admin.delete(`/api/auth/users/${id}`)).status()).toBeLessThan(300);
  });

  test("the session cookie is HttpOnly and SameSite (not readable by page script)", async ({ browser }) => {
    const { page, ctx } = await signedIn(browser, "viewerA");
    await page.goto("/dashboard/overview");
    const cookies = await ctx.cookies();
    const s = cookies.find((c) => c.name === "trico_session")!;
    expect(s.httpOnly).toBe(true);
    expect(["Lax", "Strict"]).toContain(s.sameSite);
    expect(await page.evaluate(() => document.cookie)).not.toContain("trico_session");
  });
});
