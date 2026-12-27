// Route-handler tests for SCIM provisioning. The real handlers run; the Go API (fetch) and the session are replaced.
// Synthetic data only.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";

const nodeRequire = createRequire(join(process.cwd(), "package.json"));
const serverOnly = nodeRequire.resolve("server-only");
nodeRequire.cache[serverOnly] = { id: serverOnly, filename: serverOnly, loaded: true, exports: {}, children: [], paths: [] } as unknown as NodeModule;

process.env.SENTINEL_JIT_SECRET ??= "x".repeat(48);
process.env.SESSION_SECRET ??= "s".repeat(48);
process.env.SENTINEL_API_URL = "http://go.test";
process.env.IDENTITY_SOURCE = "postgres";

const st = {
  session: null as null | Record<string, unknown>,
  go: [] as Array<{ url: string; method: string; headers: Record<string, string>; body: string | undefined }>,
  answer: { status: 200, body: {} as unknown },
  logs: [] as string[],
};

mock.module("@/lib/auth", { namedExports: { verifySession: async () => st.session, sessionCookieName: () => "session" } });
mock.module("next/headers", { namedExports: { cookies: async () => ({ get: () => ({ value: "cookie" }) }) } });
mock.module("@/lib/jit-token", { namedExports: { getJitToken: async () => "JIT", isJitSessionUnavailable: () => false } });

globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
  st.go.push({ url: String(url), method: init.method ?? "GET", headers: init.headers as Record<string, string>, body: init.body as string | undefined });
  return new Response(JSON.stringify(st.answer.body), { status: st.answer.status, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;
for (const level of ["log", "warn", "error", "info"] as const) console[level] = (...a: unknown[]) => { st.logs.push(a.map(String).join(" ")); };

const admin = { email: "a@a.test", role: "ADMIN", tenantId: "t-a", mfa: true };
const ID = "4f9c1d2e-0000-4000-8000-000000000001";
const reset = (answer: { status: number; body: unknown } = { status: 200, body: {} }, session: Record<string, unknown> | null = admin) =>
  Object.assign(st, { go: [], logs: [], answer, session });
const req = (method: string, body?: string) => new Request("http://localhost/api/scim", { method, body });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

const tokens = () => import("../app/api/scim/tokens/route");
const calls: Array<[string, string, () => Promise<Response>]> = [
  ["GET", "/api/scim/tokens", async () => (await tokens()).GET()],
  ["POST", "/api/scim/tokens", async () => (await tokens()).POST(req("POST", '{"name":"Directory"}'))],
  ["DELETE", `/api/scim/tokens/${ID}`, async () => (await import("../app/api/scim/tokens/[id]/route")).DELETE(req("DELETE"), ctx(ID))],
  ["GET", "/api/scim/groups", async () => (await import("../app/api/scim/groups/route")).GET()],
  ["PUT", `/api/scim/groups/${ID}/role`, async () => (await import("../app/api/scim/groups/[id]/role/route")).PUT(req("PUT", '{"role":"SECOPS"}'), ctx(ID))],
];

test("an organisation admin is proxied to Go with their own token", async () => {
  for (const [method, path, call] of calls) {
    reset({ status: 200, body: { token: "t" } });
    const res = await call();
    assert.equal(res.status, 200, path);
    assert.equal(st.go[0].url, `http://go.test${path}`);
    assert.equal(st.go[0].method, method);
    assert.equal(st.go[0].headers.Authorization, "Bearer JIT");
  }
});

test("signed out, another role or the platform organisation never reaches Go", async () => {
  const { PLATFORM_TENANT } = await import("./tenant-assign");
  for (const [session, status, code] of [
    [null, 401, "authentication_required"],
    [{ ...admin, role: "SECOPS" }, 403, "organisation_admin_only"],
    [{ ...admin, tenantId: PLATFORM_TENANT }, 403, "scim_not_available_for_platform"],
  ] as const) {
    for (const [method, path, call] of calls) {
      reset(undefined, session);
      const r = await call();
      assert.deepEqual([r.status, (await r.json()).error], [status, code], `${method} ${path}`);
      assert.equal(st.go.length, 0);
    }
  }
});

test("an id that is not a UUID never reaches Go", async () => {
  const del = (await import("../app/api/scim/tokens/[id]/route")).DELETE;
  const put = (await import("../app/api/scim/groups/[id]/role/route")).PUT;
  for (const id of ["", ".", "..", "a/b", "a%2Fb", "u1", `${ID}x`, `${ID}?a=1`]) {
    reset();
    assert.equal((await del(req("DELETE"), ctx(id))).status, 400, id);
    assert.equal((await put(req("PUT", '{"role":null}'), ctx(id))).status, 400, id);
    assert.equal(st.go.length, 0);
  }
});

test("an oversized body is refused before Go", async () => {
  const big = JSON.stringify({ name: "x".repeat(5000) });
  reset();
  assert.equal((await (await tokens()).POST(req("POST", big))).status, 413);
  assert.equal((await (await import("../app/api/scim/groups/[id]/role/route")).PUT(req("PUT", big), ctx(ID))).status, 413);
  assert.equal(st.go.length, 0);
});

test("the new token is passed through once, not cached and not logged", async () => {
  reset({ status: 201, body: { id: ID, name: "Directory", token: "synthetic-token-value" } });
  const r = await (await tokens()).POST(req("POST", '{"name":"Directory"}'));
  assert.equal(r.status, 201);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.equal((await r.json()).token, "synthetic-token-value");
  assert.equal(st.go[0].body, '{"name":"Directory"}');
  assert.ok(!st.logs.join().includes("synthetic-token-value"));
});

test("a create answer without a token is not reported as done", async () => {
  reset({ status: 201, body: { id: ID } });
  assert.equal((await (await tokens()).POST(req("POST", '{"name":"Directory"}'))).status, 502);
});

test("Go's refusal codes reach the browser", async () => {
  for (const [status, error] of [[409, "last_admin"], [400, "invalid_role"], [403, "mfa_required"], [404, "not_found"]] as const) {
    reset({ status, body: { error } });
    const r = await calls[4][2]();
    assert.deepEqual([r.status, (await r.json()).error], [status, error]);
  }
});

test("without the identity store that sign-in would read, provisioning is not available", async () => {
  process.env.IDENTITY_SOURCE = "legacy";
  try {
    for (const [, path, call] of calls) {
      reset();
      assert.equal((await call()).status, 501, path);
      assert.equal(st.go.length, 0, path);
    }
  } finally {
    process.env.IDENTITY_SOURCE = "postgres";
  }
});
