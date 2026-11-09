import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

process.env["DEMO_ADMIN_PASSWORD"] ||= "x".repeat(16);
process.env["SENTINEL_JIT_SECRET"] ||= "j".repeat(40);
process.env["SESSION_SECRET"] ||= "s".repeat(40);
process.env["BOOTSTRAP_RESET_TOKEN"] ||= "b".repeat(40);
process.env["SENTINEL_API_URL"] ||= "http://127.0.0.1:1";

// The session lineage's authentication time (sat) for the Go token contract
// (docs/02_Company/Backend/AUTH_CONTRACT_BFF_GO.md §2, F2/F3/F7).

const b64 = (s: string) => Buffer.from(s).toString("base64url");
const decode = (tok: string) => JSON.parse(Buffer.from(tok.split(".")[0], "base64url").toString("utf8"));

/** A correctly signed session cookie with an arbitrary payload (to model cookies issued before sat existed). */
function forgeSigned(payload: Record<string, unknown>, keySuffix = ""): string {
  const p = b64(JSON.stringify(payload));
  const sig = createHmac("sha256", process.env["SENTINEL_JIT_SECRET"]! + keySuffix).update(p).digest("base64url");
  return `${p}.${sig}`;
}

test("sign-in: sat is this token's iat, i.e. max(now, sessions_valid_after)", async () => {
  const auth = await import("./auth");
  const now = Math.floor(Date.now() / 1000);
  const plain = await auth.verifySession(await auth.signSession("a@x.test", "VIEWER", "t"), "", false);
  assert.ok(plain && plain.sat === plain.iat && Math.abs(plain.sat - now) <= 1);
  const cut = now + 2; // the cut-off is (rounded up) in the next seconds
  const after = await auth.verifySession(await auth.signSession("a@x.test", "VIEWER", "t", "", false, false, false, cut), "", false);
  assert.equal(after?.sat, cut);
  const r = await auth.verifyRefreshToken(await auth.signRefreshToken("a@x.test", "VIEWER", "t", false, cut));
  assert.equal(r?.sat, cut);
});

test("refresh / re-issue: an explicit sat is carried unchanged into both tokens", async () => {
  const auth = await import("./auth");
  const lineage = Math.floor(Date.now() / 1000) - 3600;
  const s = await auth.verifySession(await auth.signSession("a@x.test", "VIEWER", "t", "", false, false, false, 0, Infinity, lineage), "", false);
  assert.equal(s?.sat, lineage);
  assert.ok(s && s.iat > lineage, "the token is new, the lineage is not");
  const r = await auth.verifyRefreshToken(await auth.signRefreshToken("a@x.test", "VIEWER", "t", false, 0, lineage, lineage));
  assert.equal(r?.sat, lineage);
});

test("a cookie without sat is not a session (the client refreshes), except for sign-out, which must revoke it", async () => {
  const auth = await import("./auth");
  const now = Math.floor(Date.now() / 1000);
  const legacy = forgeSigned({ email: "a@x.test", role: "VIEWER", tenantId: "t", exp: now + 600, iat: now, jti: "0123456789abcdef0123456789abcdef", uat: "none" });
  assert.equal(await auth.verifySession(legacy, "", false), null);
  const forLogout = await auth.verifySession(legacy, "", false, false);
  assert.equal(forLogout?.jti, "0123456789abcdef0123456789abcdef");
});

test("a malformed sat is never accepted, not even for sign-out", async () => {
  const auth = await import("./auth");
  const now = Math.floor(Date.now() / 1000);
  for (const sat of [now * 1000, now + 3600, -1, 0, 1.5, "1700000000"]) {
    const t = forgeSigned({ email: "a@x.test", role: "VIEWER", tenantId: "t", exp: now + 600, iat: now, jti: "0123456789abcdef0123456789abcdef", uat: "none", sat });
    assert.equal(await auth.verifySession(t, "", false), null, `sat=${String(sat)}`);
    assert.equal(await auth.verifySession(t, "", false, false), null, `sat=${String(sat)} (logout)`);
  }
});

test("a refresh token issued before sat existed takes its original authentication time `at` as sat", async () => {
  const auth = await import("./auth");
  const now = Math.floor(Date.now() / 1000);
  const at = now - 7200;
  const old = forgeSigned({ email: "a@x.test", role: "VIEWER", tenantId: "t", jti: "r".repeat(32), iat: now - 60, exp: now + 3600, at }, ":refresh");
  const r = await auth.verifyRefreshToken(old);
  assert.equal(r?.sat, at);
  const bad = forgeSigned({ email: "a@x.test", role: "VIEWER", tenantId: "t", jti: "r".repeat(32), iat: now - 60, exp: now + 3600, at, sat: now * 1000 }, ":refresh");
  assert.equal(await auth.verifyRefreshToken(bad), null);
});

test("the signed cookie payload itself carries sat (what middleware and the minter read)", async () => {
  const auth = await import("./auth");
  const tok = await auth.signSession("a@x.test", "VIEWER", "t");
  const p = decode(tok);
  assert.ok(Number.isInteger(p.sat) && p.sat === p.iat);
});
