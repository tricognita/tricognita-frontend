import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { createRequire } from "node:module";
import { join } from "node:path";

// lib/env imports Next's `server-only` guard, which throws outside a React server context. Neutralise it for this
// file only (same approach as lib/upstream-path.test.ts); production imports are untouched.
const nodeRequire = createRequire(join(process.cwd(), "package.json"));
const serverOnly = nodeRequire.resolve("server-only");
nodeRequire.cache[serverOnly] = { id: serverOnly, filename: serverOnly, loaded: true, exports: {}, children: [], paths: [] } as unknown as NodeModule;
const { getJitToken, isJitSessionUnavailable } = nodeRequire("./lib/jit-token.ts") as typeof import("./jit-token");

// A user token must carry the issue time (sat) of the verified session it speaks for, so the Go API can refuse it
// after an MFA reset, demotion or password write. When the session cannot vouch for the subject, no token is minted.

const decode = (tok: string) => JSON.parse(Buffer.from(tok.split(".")[1], "base64url").toString("utf8"));

beforeEach(() => {
  // Synthetic values only, so lib/env's start-up validation passes in this process.
  process.env.SENTINEL_JIT_SECRET = "x".repeat(48);
  process.env.SESSION_SECRET ??= "s".repeat(48);
  process.env.BOOTSTRAP_RESET_TOKEN ??= "b".repeat(32);
  process.env.SENTINEL_API_URL ??= "http://127.0.0.1:1";
  process.env.DEMO_ADMIN_PASSWORD ??= "d".repeat(16);
  delete process.env.VERCEL_OIDC_TOKEN;
});

const SAT = 1_700_000_000; // a past second: sat may never be after the token's iat (+60 s)
const JTI = "0123456789abcdef0123456789abcdef"; // the session's jti (randomJti shape)

test("a token minted from a verified session carries that session's sat, jti and mfa", async () => {
  const p = decode(await getJitToken({ sub: "a@x.test", tenantId: "t1", role: "ADMIN", sat: SAT, jti: JTI, mfa: true }));
  assert.equal(p.sat, SAT);
  assert.equal(p.jti, JTI, "jti must be the SESSION's jti (the key BFF logout writes to jti:rev:), not a per-token id");
  assert.equal(p.mfa, true);
  assert.equal(p.sub, "a@x.test");
});

test("golden claims: integer-second sat <= iat, session jti, 15-minute lifetime, HS256/JIT header", async () => {
  const tok = await getJitToken({ sub: "a@x.test", tenantId: "t1", role: "VIEWER", sat: SAT, jti: JTI });
  const header = JSON.parse(Buffer.from(tok.split(".")[0], "base64url").toString("utf8"));
  assert.deepEqual(header, { alg: "HS256", typ: "JIT" });
  const p = decode(tok);
  assert.ok(Number.isInteger(p.sat) && p.sat > 0 && p.sat <= p.iat, "sat is integer seconds, not after iat");
  assert.equal(p.exp - p.iat, 900);
  assert.equal(p.tenant_id, "t1");
  assert.match(p.jti, /^[A-Za-z0-9_-]{16,128}$/);
});

test("a user token needs BOTH sat and jti; malformed values are refused, never sent", async () => {
  const bad: Array<Record<string, unknown>> = [
    { sat: SAT },                                   // jti missing: Go answers 401 session_revoked
    { jti: JTI },                                   // sat missing
    { sat: SAT * 1000, jti: JTI },                  // milliseconds
    { sat: Math.floor(Date.now() / 1000) + 3600, jti: JTI }, // in the future
    { sat: SAT + 0.5, jti: JTI },                   // not an integer
    { sat: SAT, jti: "short" },                     // too short for Go's jti rule
    { sat: SAT, jti: "has spaces in it, 1234567" }, // outside [A-Za-z0-9_-]
  ];
  for (const extra of bad) {
    await assert.rejects(
      getJitToken({ sub: "a@x.test", tenantId: "t1", role: "ADMIN", ...extra } as never),
      (e) => isJitSessionUnavailable(e),
      JSON.stringify(extra),
    );
  }
});

test("no HMAC secret means no token: the VERCEL_OIDC_TOKEN fallback is gone", async () => {
  process.env.SENTINEL_JIT_SECRET = "too-short";
  process.env.VERCEL_OIDC_TOKEN = "oidc-should-not-be-used";
  await assert.rejects(getJitToken({ sub: "a@x.test", tenantId: "t1", role: "ADMIN", sat: SAT, jti: JTI }), /JIT credentials missing/);
});

test("no verifiable session (no request cookie here) means no token, not a token without sat", async () => {
  await assert.rejects(getJitToken({ sub: "a@x.test", tenantId: "t1", role: "ADMIN" }), (e) => isJitSessionUnavailable(e));
  await assert.rejects(getJitToken({ sub: "a@x.test", tenantId: "t1", role: "ADMIN", sat: 0, jti: JTI }), (e) => isJitSessionUnavailable(e));
  await assert.rejects(getJitToken({ sub: "a@x.test", tenantId: "t1", role: "ADMIN", sat: -5, jti: JTI }), (e) => isJitSessionUnavailable(e));
});

test("a session failure is not papered over with another credential", async () => {
  process.env.VERCEL_OIDC_TOKEN = "oidc-should-not-be-used";
  await assert.rejects(getJitToken({ sub: "a@x.test", tenantId: "t1", role: "ADMIN" }), (e) => isJitSessionUnavailable(e));
});

test("only the named service principal gets a token without sat", async () => {
  const p = decode(await getJitToken({ sub: "health-probe", tenantId: "t1", role: "OPERATOR" }));
  assert.equal(p.sat, undefined);
  assert.equal(p.jti, undefined);
  assert.equal(p.sub, "health-probe");
  await assert.rejects(getJitToken({ sub: "health-probe-x", tenantId: "t1", role: "OPERATOR" }), (e) => isJitSessionUnavailable(e));
});
