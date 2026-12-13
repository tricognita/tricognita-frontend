import { test, expect } from "@playwright/test";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { NEW_PW, TENANT_A } from "../support/env";
import { newClient, login, post, get, enrolMfa, createSettledUser } from "../support/api";
import { goClient } from "../support/go";
import { mintJit } from "../support/jit";

// LOCAL. Which layer ends a session voided by an MFA reset, made deterministic. The edge caches each account's
// liveness profile for TTL_MS (lib/session-live.ts, 10 s after PERF-1), so the FIRST request after a reset is refused either by the
// edge (fresh lookup: 401 session_revoked, cookies cleared) or, inside the TTL window, by the Go API (the token's
// `sat` predates the cut-off). Spec 32 used to assume the second case and then expect /me to say "session_revoked"
// on a cookie the edge had already cleared; that only held when the run was fast enough to hit the stale cache.

const CACHE_TTL_MS = 10_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stamp = Date.now();

async function mfaAdminWithSession(tag: string) {
  const admin = await newClient();
  await login(admin, PERSONAS.adminA.email, PERSONA_PW);
  const email = `layers.${tag}.${stamp}@acme.e2e.test`;
  const u = await createSettledUser(admin, { name: `Layers ${tag}`, email, role: "ADMIN", password: NEW_PW });
  const secret = await enrolMfa(u.client);
  const before = await newClient();
  // At or after the session's own issue time, and before the reset below: a valid `sat` for this session.
  const iat = Math.floor(Date.now() / 1000);
  expect((await login(before, email, NEW_PW, secret)).status).toBe(200);
  expect((await get(before, "/api/auth/users")).status).toBe(200); // the edge now holds a "live" profile
  return { admin, email, userId: u.id, before, iat };
}

test("edge: once the cached profile has expired, the first request after a reset is refused at the edge and the cookie is cleared", async () => {
  const s = await mfaAdminWithSession("edge");
  expect((await post(s.admin, "/api/auth/admin-reset-mfa", { userId: s.userId, confirm: s.email })).status).toBe(200);
  await sleep(CACHE_TTL_MS + 500);
  const data = await get(s.before, "/api/controls");
  expect(data.status).toBe(401);
  expect(data.body.reason, JSON.stringify(data.body)).toBe("session_revoked");
  // The edge cleared the cookie with that answer, so /me has no session left to describe: plain 401, no reason.
  const me = await get(s.before, "/api/auth/me");
  expect(me.status).toBe(401);
  expect(me.body.reason).toBeUndefined();
  expect([200, 204]).toContain((await s.admin.delete(`/api/auth/users/${s.userId}`)).status());
});

test("Go API: a token minted for the pre-reset session is refused by the API itself, whatever the edge cache says", async () => {
  const s = await mfaAdminWithSession("go");
  expect((await post(s.admin, "/api/auth/admin-reset-mfa", { userId: s.userId, confirm: s.email })).status).toBe(200);
  // Straight to Go, no edge: sat is the old session's issue time, which is before the reset's cut-off.
  const go = await goClient(mintJit({ sub: s.email, tenant: TENANT_A.slug, role: "ADMIN", mfa: true, sat: s.iat }));
  const r = await go.get("/api/controls");
  expect(r.status()).toBe(401);
  expect(((await r.json().catch(() => ({}))) as { error?: string }).error).toBe("session_revoked");
  // Positive control: a token whose session started after the reset is not refused for that reason.
  const fresh = await goClient(mintJit({ sub: s.email, tenant: TENANT_A.slug, role: "ADMIN", mfa: true, sat: Math.floor(Date.now() / 1000) + 2 }));
  const ok = await fresh.get("/api/controls");
  expect(((await ok.json().catch(() => ({}))) as { error?: string }).error).not.toBe("session_revoked");
  expect([200, 204]).toContain((await s.admin.delete(`/api/auth/users/${s.userId}`)).status());
});
