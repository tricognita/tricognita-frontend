import { test, expect } from "@playwright/test";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { NEW_PW, TENANT_A } from "../support/env";
import { newClient, login, get, post, createSettledUser, cookieValue } from "../support/api";
import { goClient } from "../support/go";
import { mintJit } from "../support/jit";

// LOCAL, against the real Go API (backend PR #71 + #72). The BFF -> Go token contract
// (docs/02_Company/Backend/AUTH_CONTRACT_BFF_GO.md): every user token carries the session lineage's `sat` and the
// SESSION's `jti`; a BFF sign-out writes jti:rev:<jti>, which Go reads, so a captured Go token dies with the session.
// "Captured" tokens are re-minted here from the session cookie's own claims, exactly as lib/jit-token.ts does.

const stamp = Date.now();
const decode = (tok: string) => JSON.parse(Buffer.from(tok.split(".")[0], "base64url").toString("utf8"));
const errOf = async (r: { json(): Promise<unknown> }) => ((await r.json().catch(() => ({}))) as { error?: string }).error;

async function viewer(tag: string) {
  const admin = await newClient();
  await login(admin, PERSONAS.adminA.email, PERSONA_PW);
  const email = `contract.${tag}.${stamp}@acme.e2e.test`;
  const u = await createSettledUser(admin, { name: `Contract ${tag}`, email, role: "VIEWER", password: NEW_PW });
  return { admin, email, ...u };
}

test("a Postgres user's session works end to end: the cookie carries sat + jti and the BFF's own token is accepted by Go", async () => {
  const u = await viewer("ok");
  const s = decode(await cookieValue(u.client, "trico_session"));
  expect(Number.isInteger(s.sat) && s.sat > 0 && s.sat <= s.iat, JSON.stringify(s)).toBe(true);
  expect(s.jti).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
  // Through the BFF: the real minter's token must satisfy Go for a user WITH a users row (was 401 session_revoked).
  const r = await get(u.client, "/api/controls");
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  // Negative controls straight to Go: the same session without jti, or without sat, is refused.
  for (const bad of [{ jti: "" }, { sat: 0 }]) {
    const go = await goClient(mintJit({ sub: u.email, tenant: TENANT_A.slug, role: "VIEWER", sat: s.sat, jti: s.jti, ...bad }));
    const g = await go.get("/api/controls");
    expect(g.status(), JSON.stringify(bad)).toBe(401);
    expect(await errOf(g)).toBe("session_revoked");
  }
  expect([200, 204]).toContain((await u.admin.delete(`/api/auth/users/${u.id}`)).status());
});

test("sign-out reaches Go: a captured token for the session is refused with token_revoked, the old cookie is dead", async () => {
  const u = await viewer("logout");
  const cookie = await cookieValue(u.client, "trico_session");
  const s = decode(cookie);
  const captured = await goClient(mintJit({ sub: u.email, tenant: TENANT_A.slug, role: "VIEWER", sat: s.sat, jti: s.jti }));
  expect((await captured.get("/api/controls")).status(), "positive control before sign-out").toBe(200);

  const out = await post(u.client, "/api/auth/logout", {});
  expect(out.status, JSON.stringify(out.body)).toBe(200);
  expect(out.body.revoked).toBe(true);

  const after = await captured.get("/api/controls");
  expect(after.status()).toBe(401);
  expect(await errOf(after)).toBe("token_revoked");
  // Replaying the old cookie on the BFF is refused too.
  const replay = await newClient();
  const rr = await replay.get("/api/controls", { headers: { Cookie: `trico_session=${cookie}` } });
  expect(rr.status()).toBe(401);
  expect([200, 204]).toContain((await u.admin.delete(`/api/auth/users/${u.id}`)).status());
});

test("self-service account deletion deactivates the Go identity: no sign-in, no refresh, no Go token for the old session", async () => {
  const u = await viewer("delete");
  const s = decode(await cookieValue(u.client, "trico_session"));
  const refresh = await cookieValue(u.client, "trico_refresh");
  const del = await u.client.delete("/api/auth/account");
  expect(del.status(), await del.text()).toBe(200);

  // A token for the old session (its sat precedes the deactivation cut-off, its jti is revoked) is refused by Go.
  const go = await goClient(mintJit({ sub: u.email, tenant: TENANT_A.slug, role: "VIEWER", sat: s.sat, jti: s.jti }));
  const g = await go.get("/api/controls");
  expect(g.status()).toBe(401);
  expect(["session_revoked", "token_revoked"]).toContain(await errOf(g));
  // The refresh token cannot be redeemed, and the account cannot sign in again.
  const c = await newClient();
  const rf = await c.post("/api/auth/refresh", { headers: { Cookie: `trico_refresh=${refresh}` }, data: {} });
  expect(rf.status()).toBe(401);
  const again = await login(await newClient(), u.email, NEW_PW);
  expect(again.status).not.toBe(200);
});
