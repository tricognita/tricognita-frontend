// Route-handler tests for /api/auth/mfa/recovery: the real GET/POST functions are called; only the edges are replaced
// (cookie store, session verification, the Go API client, the Redis attempt limiter, token revocation). Synthetic data.
// Needs `node --experimental-test-module-mocks` (see the "test" script).
import { test, mock } from "node:test";
import assert from "node:assert/strict";

type Session = { email: string; jti: string; exp: number } | null;
const state = {
  session: { email: "admin@a.test", jti: "jti-1", exp: Math.floor(Date.now() / 1000) + 600 } as Session,
  generate: (async () => ({ codes: ["AAAA-BBBB-CCCC"] })) as (email: string, code: string) => Promise<unknown>,
  status: (async () => 7) as (email: string) => Promise<number>,
  limited: false,
  revoked: [] as string[],
  refreshDeleted: [] as string[],
};
class IdentityDown extends Error {}
mock.module("next/headers", { namedExports: { cookies: async () => ({ get: (n: string) => (n.includes("refresh") ? { value: "rt-1" } : { value: "sess" }) }) } });
mock.module("@/lib/auth", { namedExports: { verifySession: async () => state.session, sessionCookieName: () => "session", refreshCookieName: () => "refresh" } });
mock.module("@/lib/users-go", {
  namedExports: {
    mfaRecoveryGenerate: (e: string, c: string) => state.generate(e, c),
    mfaRecoveryStatus: (e: string) => state.status(e),
    isIdentityUnavailable: (e: unknown) => e instanceof IdentityDown,
    isMfaKeyUnavailable: () => false,
  },
});
mock.module("@/lib/mfa-attempts", {
  namedExports: { withMfaCodeLimit: async (_e: string, fn: () => Promise<unknown>) => (state.limited ? { limited: true, retryAfterSeconds: 42 } : { limited: false, result: await fn() }) },
});
mock.module("@/lib/token-store", { namedExports: { deleteRefreshToken: async (t: string) => { state.refreshDeleted.push(t); }, revokeJti: async (j: string) => { state.revoked.push(j); } } });

const post = async (body: unknown, raw = false) => {
  const { POST } = await import("../app/api/auth/mfa/recovery/route");
  return POST(new Request("http://localhost/api/auth/mfa/recovery", { method: "POST", body: raw ? String(body) : JSON.stringify(body) }));
};
const get = async () => (await import("../app/api/auth/mfa/recovery/route")).GET();
const reset = () => { state.session = { email: "admin@a.test", jti: "jti-1", exp: Math.floor(Date.now() / 1000) + 600 }; state.limited = false; state.revoked = []; state.refreshDeleted = []; process.env.IDENTITY_SOURCE = "postgres"; };

test("no session: 401 no-store on GET and POST", async () => {
  reset(); state.session = null;
  for (const r of [await get(), await post({ code: "123456" })]) {
    assert.equal(r.status, 401);
    assert.equal(r.headers.get("cache-control"), "no-store");
  }
});

test("legacy identity store: 501, nothing generated", async () => {
  reset(); process.env.IDENTITY_SOURCE = "memory";
  let called = false; state.generate = async () => { called = true; return { codes: [] }; };
  assert.equal((await post({ code: "123456" })).status, 501);
  assert.equal((await get()).status, 501);
  assert.equal(called, false);
});

test("GET returns only a count, never codes", async () => {
  reset(); state.status = async () => 7;
  const r = await get();
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { remaining: 7 });
});

test("POST validation: bad JSON 400 invalid_body, missing code 400 missing_fields", async () => {
  reset();
  const a = await post("{not json", true);
  assert.equal(a.status, 400); assert.equal((await a.json()).error, "invalid_body");
  const b = await post({ code: 123456 });
  assert.equal(b.status, 400); assert.equal((await b.json()).error, "missing_fields");
});

test("wrong authenticator code: 400 invalid_code, session untouched, no codes in the body", async () => {
  reset(); state.generate = async () => "invalid_code";
  const r = await post({ code: "000000" });
  assert.equal(r.status, 400);
  const j = await r.json();
  assert.equal(j.error, "invalid_code"); assert.equal(j.codes, undefined);
  assert.deepEqual(state.revoked, []);
});

test("rate limited: 429 with Retry-After, the API is never called", async () => {
  reset(); state.limited = true; let called = false; state.generate = async () => { called = true; return { codes: [] }; };
  const r = await post({ code: "123456" });
  assert.equal(r.status, 429); assert.equal(r.headers.get("retry-after"), "42"); assert.equal(called, false);
});

test("success: codes returned once with no-store, this session is ended and its cookies cleared", async () => {
  reset(); state.generate = async () => ({ codes: ["AAAA-BBBB-CCCC", "DDDD-EEEE-FFFF"] });
  const r = await post({ code: "123456" });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const j = await r.json();
  assert.deepEqual(j, { ok: true, reauth: true, codes: ["AAAA-BBBB-CCCC", "DDDD-EEEE-FFFF"] });
  assert.deepEqual(state.revoked, ["jti-1"]); assert.deepEqual(state.refreshDeleted, ["rt-1"]);
  assert.ok((r.headers.get("set-cookie") ?? "").includes("Max-Age=0") || /expires=/i.test(r.headers.get("set-cookie") ?? ""), "auth cookies cleared");
});

test("API outage: 503 identity_unavailable with a request id; unexpected error: 502 mfa_error, request id, no internals", async () => {
  reset(); state.generate = async () => { throw new IdentityDown("down"); };
  const a = await post({ code: "123456" });
  assert.equal(a.status, 503); const ja = await a.json();
  assert.equal(ja.error, "identity_unavailable"); assert.ok(ja.requestId); assert.equal(a.headers.get("x-request-id"), ja.requestId);
  state.generate = async () => { throw new Error("pg: password=hunter2 at 10.0.0.5"); };
  const logged: string[] = [];
  const spy = mock.method(console, "error", (...a: unknown[]) => { logged.push(a.map(String).join(" ")); });
  const b = await post({ code: "123456" });
  spy.mock.restore();
  assert.equal(b.status, 502); const jb = await b.json();
  assert.equal(jb.error, "mfa_error"); assert.ok(!JSON.stringify(jb).includes("hunter2"));
  assert.equal(logged.length, 1, "one structured error line");
  assert.ok(!/hunter2|10\.0\.0\.5/.test(logged[0]), "the raw error text never reaches the log");
  assert.ok(logged[0].includes(jb.requestId) && logged[0].includes("unexpected_error"), "log carries the request id and a fixed label");
  // A known API code is kept (mfa_not_enabled is a 409 the UI explains).
  state.generate = async () => { throw new Error("mfa_not_enabled"); };
  const c = await post({ code: "123456" });
  assert.equal(c.status, 409); assert.equal((await c.json()).error, "mfa_not_enabled");
});
