import { test, expect, type APIRequestContext } from "@playwright/test";
import { newClient, login, post, get, enrolMfa, createSettledUser } from "../support/api";
import { NEW_PW, PLATFORM_EMAIL, PERSONA_PW } from "../support/env";
import { PERSONAS, readState } from "../support/personas";

// LOCAL. Platform-only BFF routes hold platform-wide or server-file data (every tenant's outgoing mail, the
// fleet report, platform health). Spec 37 covers customer ADMIN/SECOPS, unauthenticated callers and the platform
// admin's own access. This spec adds: an ordinary tenant user; a SECOND platform ADMIN whose old cookie is used
// immediately after being demoted or having MFA reset (inside the edge's 2 s liveness cache; asserted); a
// signed-out cookie; and a forged cookie. Everything goes through the BFF, as the browser would.
const ROUTES = ["/api/system-health", "/api/email-logs", "/api/export?format=json"];
const WINDOW_MS = 2_000;
const stamp = Date.now();

async function platformAdmin(): Promise<APIRequestContext> {
  const c = await newClient();
  const r = await login(c, PLATFORM_EMAIL, PERSONA_PW, readState().platformMfaSecret);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return c;
}

/** A second platform ADMIN with MFA and a primed session (the edge has cached it as live). */
async function secondPlatformAdmin(platform: APIRequestContext, tag: string) {
  const email = `platform2.${tag}.${stamp}@platform.e2e.test`;
  const u = await createSettledUser(platform, { name: `Platform two ${tag}`, email, role: "ADMIN", password: NEW_PW });
  const secret = await enrolMfa(u.client);
  const old = await newClient();
  const signed = await login(old, email, NEW_PW, secret);
  expect(signed.status, JSON.stringify(signed.body)).toBe(200);
  for (const p of ROUTES) {
    const r = await get(old, p);
    expect([401, 403], `positive control: the platform ADMIN reaches ${p} (got ${r.status})`).not.toContain(r.status);
  }
  return { email, id: u.id, old };
}

test("an ordinary tenant user is refused on every platform-only route", async () => {
  const c = await newClient();
  expect((await login(c, PERSONAS.viewerA.email, PERSONA_PW)).status).toBe(200);
  for (const p of ROUTES) expect((await get(c, p)).status, p).toBe(403);
});

for (const kind of ["demotion", "mfa-reset"] as const) {
  test(`${kind}: a platform ADMIN's old cookie reaches no platform-only route inside the cache window`, async () => {
    const platform = await platformAdmin();
    const s = await secondPlatformAdmin(platform, kind);
    const changed = Date.now();
    if (kind === "demotion") {
      const r = await platform.patch(`/api/auth/users/${s.id}`, { data: { role: "VIEWER" } });
      expect(r.status(), await r.text()).toBe(200);
    } else {
      expect((await post(platform, "/api/auth/admin-reset-mfa", { userId: s.id, confirm: s.email })).status).toBe(200);
    }
    const firstAttemptAt = Date.now() - changed;
    const seen: Record<string, number> = {};
    for (const p of ROUTES) seen[p] = (await get(s.old, p)).status;
    expect(firstAttemptAt, "precondition: the first attempt started inside the 2 s cache window").toBeLessThan(WINDOW_MS);
    for (const p of ROUTES) expect(seen[p], `${p}: ${JSON.stringify(seen)}`).toBe(401);
    // The platform admin who made the change is unaffected.
    expect([401, 403]).not.toContain((await get(platform, "/api/email-logs")).status);
    expect([200, 204]).toContain((await platform.delete(`/api/auth/users/${s.id}`)).status());
  });
}

test("a signed-out platform ADMIN cookie and a forged cookie are refused", async () => {
  const platform = await platformAdmin();
  const s = await secondPlatformAdmin(platform, "signout");
  const st = await s.old.storageState();
  const cookie = st.cookies.find((c) => c.name === "trico_session");
  expect(cookie, "session cookie present").toBeTruthy();
  expect((await post(s.old, "/api/auth/logout", {})).status).toBe(200);
  // Replay the signed-out cookie value explicitly: it is revoked server-side, not merely cleared in this jar.
  for (const p of ROUTES) {
    const r = await s.old.get(p, { headers: { Cookie: `trico_session=${cookie!.value}` } });
    expect(r.status(), `signed-out cookie on ${p}`).toBe(401);
  }
  const forged = await newClient();
  for (const p of ROUTES) {
    const r = await forged.get(p, { headers: { Cookie: `trico_session=${cookie!.value.slice(0, -4)}AAAA` } });
    expect(r.status(), `forged cookie on ${p}`).toBe(401);
  }
  expect([200, 204]).toContain((await platform.delete(`/api/auth/users/${s.id}`)).status());
});
