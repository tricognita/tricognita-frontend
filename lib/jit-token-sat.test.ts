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

test("a token minted from a verified session carries that session's sat and mfa", async () => {
  const p = decode(await getJitToken({ sub: "a@x.test", tenantId: "t1", role: "ADMIN", sat: 1_800_000_000, mfa: true }));
  assert.equal(p.sat, 1_800_000_000);
  assert.equal(p.mfa, true);
  assert.equal(p.sub, "a@x.test");
});

test("no verifiable session (no request cookie here) means no token, not a token without sat", async () => {
  await assert.rejects(getJitToken({ sub: "a@x.test", tenantId: "t1", role: "ADMIN" }), (e) => isJitSessionUnavailable(e));
  await assert.rejects(getJitToken({ sub: "a@x.test", tenantId: "t1", role: "ADMIN", sat: 0 }), (e) => isJitSessionUnavailable(e));
  await assert.rejects(getJitToken({ sub: "a@x.test", tenantId: "t1", role: "ADMIN", sat: -5 }), (e) => isJitSessionUnavailable(e));
});

test("a session failure is not papered over with another credential", async () => {
  process.env.VERCEL_OIDC_TOKEN = "oidc-should-not-be-used";
  await assert.rejects(getJitToken({ sub: "a@x.test", tenantId: "t1", role: "ADMIN" }), (e) => isJitSessionUnavailable(e));
});

test("only the named service principal gets a token without sat", async () => {
  const p = decode(await getJitToken({ sub: "health-probe", tenantId: "t1", role: "OPERATOR" }));
  assert.equal(p.sat, undefined);
  assert.equal(p.sub, "health-probe");
  await assert.rejects(getJitToken({ sub: "health-probe-x", tenantId: "t1", role: "OPERATOR" }), (e) => isJitSessionUnavailable(e));
});
