import { test, expect, type APIRequestContext } from "@playwright/test";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { NEW_PW } from "../support/env";
import { newClient, login, post, get, enrolMfa, createSettledUser } from "../support/api";
import { psql } from "../support/db";

// LOCAL. The edge caches each account's liveness profile for 2 s (lib/session-live.ts). Privileged BFF routes act on
// Go with the service key and trust the cookie's role, so an old ADMIN cookie that the edge still believed "live"
// could act for up to 2 s after its owner was demoted or had MFA reset. Each case primes the cache with the old
// session, changes the account's security state, and IMMEDIATELY (inside the window, asserted) tries privileged
// identity operations with the old cookie: none may succeed or change anything.

const stamp = Date.now();
const WINDOW_MS = 2_000;

type Ctx = { admin: APIRequestContext; old: APIRequestContext; oldEmail: string; oldId: string; victimId: string; victimEmail: string };

async function setup(tag: string): Promise<Ctx> {
  const admin = await newClient();
  await login(admin, PERSONAS.adminA.email, PERSONA_PW);
  const oldEmail = `stale.${tag}.${stamp}@acme.e2e.test`;
  const u = await createSettledUser(admin, { name: `Stale ${tag}`, email: oldEmail, role: "ADMIN", password: NEW_PW });
  const secret = await enrolMfa(u.client);
  const old = await newClient();
  const signed = await login(old, oldEmail, NEW_PW, secret);
  expect(signed.status, JSON.stringify(signed.body)).toBe(200);
  const victimEmail = `victim.${tag}.${stamp}@acme.e2e.test`;
  const v = await createSettledUser(admin, { name: `Victim ${tag}`, email: victimEmail, role: "VIEWER", password: NEW_PW });
  return { admin, old, oldEmail, oldId: u.id, victimId: v.id, victimEmail };
}

/** Every privileged identity operation the old cookie tries; returns the statuses. Nothing may be 2xx. */
async function tryPrivileged(c: Ctx) {
  const pwBefore = psql(`select coalesce(password_hash,'') from users where id='${c.victimId}'`);
  const out: Record<string, number> = {};
  out["GET /api/auth/users"] = (await get(c.old, "/api/auth/users")).status;
  out["POST /api/auth/users"] = (await post(c.old, "/api/auth/users", { email: `intruder.${Math.random().toString(36).slice(2)}.${stamp}@acme.e2e.test`, name: "Intruder", role: "ADMIN" })).status;
  out["PATCH /api/auth/users/:victim"] = (await c.old.patch(`/api/auth/users/${c.victimId}`, { data: { role: "ADMIN" } })).status();
  out["POST /api/auth/admin-reset-password"] = (await post(c.old, "/api/auth/admin-reset-password", { userId: c.victimId, tempPassword: `Tmp!${stamp}Zz9aa-stale` })).status;
  out["POST /api/auth/admin-reset-mfa"] = (await post(c.old, "/api/auth/admin-reset-mfa", { userId: c.victimId, confirm: c.victimEmail })).status;
  const role = psql(`select role from users where id='${c.victimId}'`);
  const pwAfter = psql(`select coalesce(password_hash,'') from users where id='${c.victimId}'`);
  const intruders = psql(`select count(*) from users where email like 'intruder.%.${stamp}@acme.e2e.test'`);
  return { out, role, pwChanged: pwBefore !== pwAfter, intruders };
}

function assertNothingSucceeded(r: Awaited<ReturnType<typeof tryPrivileged>>) {
  for (const [op, status] of Object.entries(r.out)) {
    expect(status, `${op} with the old cookie -> ${status}; all: ${JSON.stringify(r.out)}`).toBeGreaterThanOrEqual(400);
  }
  expect(r.role, "victim's role unchanged").toBe("VIEWER");
  expect(r.pwChanged, "victim's password unchanged").toBe(false);
  expect(r.intruders, "no user invited by the old cookie").toBe("0");
}

for (const kind of ["demotion", "mfa-reset"] as const) {
  test(`${kind}: the old ADMIN cookie cannot act inside the edge cache window`, async () => {
    const c = await setup(kind);
    // Prime: the edge now holds a "live" profile for the old session.
    expect((await get(c.old, "/api/auth/users")).status).toBe(200);
    const primed = Date.now();
    if (kind === "demotion") {
      const r = await c.admin.patch(`/api/auth/users/${c.oldId}`, { data: { role: "VIEWER" } });
      expect(r.status(), await r.text()).toBe(200);
    } else {
      expect((await post(c.admin, "/api/auth/admin-reset-mfa", { userId: c.oldId, confirm: c.oldEmail })).status).toBe(200);
    }
    // The first privileged attempt must start inside the window, or this run did not test the stale case at all.
    const firstAttemptAt = Date.now() - primed;
    const r = await tryPrivileged(c);
    test.info().annotations.push({ type: "window", description: `first attempt ${firstAttemptAt} ms after priming; ${JSON.stringify(r.out)}` });
    expect(firstAttemptAt, "precondition: the first attempt started inside the 2 s cache window").toBeLessThan(WINDOW_MS);
    assertNothingSucceeded(r);
  });
}

test("an unrelated change to another user does not end a valid admin session", async () => {
  const c = await setup("unrelated");
  expect((await get(c.old, "/api/auth/users")).status).toBe(200);
  // adminA changes the victim, not the old session's account.
  expect((await c.admin.patch(`/api/auth/users/${c.victimId}`, { data: { role: "SECOPS" } })).status()).toBe(200);
  expect((await get(c.old, "/api/auth/users")).status).toBe(200);
  expect((await post(c.old, "/api/auth/admin-reset-password", { userId: c.victimId, tempPassword: `Tmp!${stamp}Zz9aa-ok` })).status).toBe(200);
});
