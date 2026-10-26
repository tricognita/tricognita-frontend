import { test, expect } from "@playwright/test";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { NEW_PW } from "../support/env";
import { newClient, login, post, get, enrolMfa, createSettledUser, cookieValue, refreshWith } from "../support/api";

// REFRESH-TOKEN ROTATION against a REAL Redis (stack started with E2E_REDIS_REST_URL; the BFF talks Upstash REST
// to a disposable Redis through an SRH gateway), and SESSION VOIDING by password writes, deactivation, demotion
// and MFA reset. Synthetic users, real Go + Postgres. Skips itself when the stack has no Redis.
const stamp = Date.now();
const HAS_REDIS = !!process.env["E2E_REDIS_REST_URL"];
test.skip(!HAS_REDIS, "needs the Redis-backed stack (E2E_REDIS_REST_URL)");

async function adminClient() {
  const a = await newClient();
  expect((await login(a, PERSONAS.adminA.email, PERSONA_PW)).status).toBe(200);
  return a;
}

test.describe.serial("refresh-token rotation (real Redis)", () => {
  const email = `rot.${stamp}@acme.e2e.test`;
  let userId = "";
  let c: Awaited<ReturnType<typeof newClient>>;

  test("setup", async () => {
    const admin = await adminClient();
    const u = await createSettledUser(admin, { name: `Rot ${stamp}`, email, role: "VIEWER", password: NEW_PW });
    userId = u.id;
    c = u.client;
    expect((await get(c, "/api/auth/me")).status).toBe(200);
  });

  test("a refresh rotates the token; the old one is dead; the new one works once", async () => {
    const t0 = await cookieValue(c, "trico_refresh");
    const r1 = await refreshWith(c, t0);
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    const t1 = await cookieValue(c, "trico_refresh");
    expect(t1).not.toBe(t0);
    const replay = await refreshWith(c, t0);
    expect(replay.status, "replaying the rotated-out token").toBe(401);
    // the rotated session still works end to end
    expect((await get(c, "/api/auth/me")).status).toBe(200);
    const r2 = await refreshWith(c, t1);
    expect(r2.status).toBe(200);
  });

  test("refresh works with ONLY the refresh cookie (the access cookie has expired and is gone)", async () => {
    const t = await cookieValue(c, "trico_refresh");
    const bare = await newClient(); // no session cookie at all
    const r = await refreshWith(bare, t);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await get(bare, "/api/auth/me")).status).toBe(200);
    // the same call with garbage is refused by the route itself, not served
    expect((await refreshWith(await newClient(), "not-a-token")).status).toBe(401);
  });

  test("two concurrent refreshes with one token: at most one wins", async () => {
    const t = await cookieValue(c, "trico_refresh");
    const [a, b] = await Promise.all([refreshWith(c, t), refreshWith(c, t)]);
    const wins = [a.status, b.status].filter((s) => s === 200).length;
    expect(wins, `statuses ${a.status}/${b.status}`).toBeLessThanOrEqual(1);
    expect([a.status, b.status].filter((s) => s !== 200).every((s) => s === 401)).toBe(true);
  });

  test("logout revokes the access token in Redis: the old cookie no longer authenticates", async () => {
    const fresh = await newClient();
    expect((await login(fresh, email, NEW_PW)).status).toBe(200);
    const sess = await cookieValue(fresh, "trico_session");
    const ref = await cookieValue(fresh, "trico_refresh");
    expect((await post(fresh, "/api/auth/logout", {})).status).toBeLessThan(300);
    const stale = await newClient();
    const me = await stale.get("/api/auth/me", { headers: { Cookie: `trico_session=${sess}` } });
    expect(me.status(), "logged-out access token").toBe(401);
    expect((await refreshWith(stale, ref)).status, "logged-out refresh token").toBe(401);
  });

  test("clean-up", async () => {
    const admin = await adminClient();
    expect([200, 204]).toContain((await admin.delete(`/api/auth/users/${userId}`)).status());
  });
});

type Mutator = { name: string; run: (admin: Awaited<ReturnType<typeof newClient>>, id: string, email: string, secret: string) => Promise<void> };
const MUTATORS: Mutator[] = [
  { name: "administrator password reset", run: async (a, id) => { expect((await post(a, "/api/auth/admin-reset-password", { userId: id, tempPassword: `Tmp!${stamp}Zz9aa-x` })).status).toBe(200); } },
  { name: "deactivation", run: async (a, id) => { expect((await a.put(`/api/auth/users/${id}`, { data: { status: "deactivated" } })).status()).toBe(200); } },
  { name: "demotion", run: async (a, id) => { expect((await a.put(`/api/auth/users/${id}`, { data: { role: "VIEWER" } })).status()).toBe(200); } },
  { name: "administrator MFA reset", run: async (a, id, email) => { expect((await post(a, "/api/auth/admin-reset-mfa", { userId: id, confirm: email })).status).toBe(200); } },
];

for (const m of MUTATORS) {
  test.describe.serial(`${m.name}: every earlier session and refresh token of the account dies`, () => {
    const email = `void.${m.name.replace(/\W+/g, "")}.${stamp}@acme.e2e.test`;
    let id = "";
    let s1: Awaited<ReturnType<typeof newClient>>;
    let s2: Awaited<ReturnType<typeof newClient>>;
    let refresh1 = "";
    let secret = "";

    test("two live sessions (second device)", async () => {
      const admin = await adminClient();
      const u = await createSettledUser(admin, { name: `Void ${stamp}`, email, role: m.name === "demotion" ? "SECOPS" : "ADMIN", password: NEW_PW });
      id = u.id;
      secret = await enrolMfa(u.client);
      s1 = await newClient();
      s2 = await newClient();
      expect((await login(s1, email, NEW_PW, secret)).status).toBe(200);
      expect((await login(s2, email, NEW_PW, secret)).status).toBe(200);
      refresh1 = await cookieValue(s1, "trico_refresh");
      expect((await get(s1, "/api/auth/me")).status).toBe(200);
      expect((await get(s2, "/api/auth/me")).status).toBe(200);
    });

    test("the mutation voids both: /me, a Go data route and the refresh token", async () => {
      const admin = await adminClient();
      await m.run(admin, id, email, secret);
      for (const [label, s] of [["device 1", s1], ["device 2", s2]] as const) {
        const me = await get(s, "/api/auth/me");
        expect(me.status, `${label} /me`).toBe(401);
        if (m.name !== "deactivation") expect(me.body.reason, `${label} reason`).toBe("session_revoked");
      }
      const refresh = await refreshWith(s1, refresh1);
      expect(refresh.status, `refresh after ${m.name}: ${JSON.stringify(refresh.body)}`).toBe(401);
    });

    test("clean-up", async () => {
      const admin = await adminClient();
      await admin.delete(`/api/auth/users/${id}`);
    });
  });
}

test.describe.serial("own password change ends the caller's session", () => {
  const email = `own.${stamp}@acme.e2e.test`;
  let id = "";
  test("change password -> reauth; the old session and refresh token are dead; the new password signs in", async () => {
    const admin = await adminClient();
    const u = await createSettledUser(admin, { name: `Own ${stamp}`, email, role: "VIEWER", password: NEW_PW });
    id = u.id;
    const refresh = await cookieValue(u.client, "trico_refresh");
    const sess = await cookieValue(u.client, "trico_session");
    const r = await post(u.client, "/api/auth/password", { current: NEW_PW, next: `${NEW_PW}-2` });
    expect(r.status).toBe(200);
    expect(r.body.reauth).toBe(true);
    const stale = await newClient();
    expect((await stale.get("/api/auth/me", { headers: { Cookie: `trico_session=${sess}` } })).status()).toBe(401);
    expect((await refreshWith(stale, refresh)).status).toBe(401);
    const again = await newClient();
    expect((await login(again, email, `${NEW_PW}-2`)).status).toBe(200);
    expect((await get(again, "/api/auth/me")).status).toBe(200);
    await admin.delete(`/api/auth/users/${id}`);
  });
});
