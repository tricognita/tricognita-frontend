// Route-handler tests for custom roles. The real handlers run; the Go API (fetch) and the session are replaced.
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
  go: [] as Array<{ url: string; method: string; body: string | undefined }>,
  answer: () => Response.json({}),
};

mock.module("@/lib/auth", { namedExports: { verifySession: async () => st.session, sessionCookieName: () => "session" } });
mock.module("next/headers", { namedExports: { cookies: async () => ({ get: () => ({ value: "cookie" }) }) } });
mock.module("@/lib/jit-token", { namedExports: { getJitToken: async () => "JIT", isJitSessionUnavailable: () => false } });

globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
  st.go.push({ url: String(url), method: init.method ?? "GET", body: init.body as string | undefined });
  return st.answer();
}) as typeof fetch;

const admin = { email: "a@example.com", role: "ADMIN", tenantId: "t-a", mfa: true };
const ID = "4f9c1d2e-0000-4000-8000-000000000001";
const reset = (answer = () => Response.json({}), session: Record<string, unknown> | null = admin) => Object.assign(st, { go: [], answer, session });
const req = (method: string, body?: string) => new Request("http://localhost/api/custom-roles", { method, body });
const ctx = <T>(p: T) => ({ params: Promise.resolve(p) });

const root = () => import("../app/api/custom-roles/route");
const one = () => import("../app/api/custom-roles/[id]/route");
const retire = () => import("../app/api/custom-roles/[id]/retire/route");
const person = () => import("../app/api/custom-roles/people/[userId]/route");

const calls: Array<[string, string, string | undefined, () => Promise<Response>]> = [
  ["GET", "/api/custom-roles", undefined, async () => (await root()).GET()],
  ["POST", "/api/custom-roles", '{"name":"R"}', async () => (await root()).POST(req("POST", '{"name":"R"}'))],
  ["PUT", `/api/custom-roles/${ID}`, '{"name":"R"}', async () => (await one()).PUT(req("PUT", '{"name":"R"}'), ctx({ id: ID }))],
  ["POST", `/api/custom-roles/${ID}/retire`, undefined, async () => (await retire()).POST(req("POST"), ctx({ id: ID }))],
  ["PUT", "/api/custom-roles/people/u1", '{"role_id":null}', async () => (await person()).PUT(req("PUT", '{"role_id":null}'), ctx({ userId: "u1" }))],
];

test("an administrator is proxied to Go", async () => {
  for (const [method, path, body, call] of calls) {
    reset();
    assert.equal((await call()).status, 200, path);
    assert.deepEqual([st.go[0].method, st.go[0].url, st.go[0].body ?? undefined], [method, `http://go.test${path}`, body]);
  }
});

test("signed out or another role never reaches Go", async () => {
  for (const [session, status] of [[null, 401], [{ ...admin, role: "SECOPS" }, 403]] as const) {
    for (const [, path, , call] of calls) {
      reset(undefined, session);
      assert.equal((await call()).status, status, path);
      assert.equal(st.go.length, 0);
    }
  }
});

test("ids that are not ids, and oversized bodies, never reach Go", async () => {
  reset();
  for (const id of ["", "..", "a/b", "people", `${ID}x`]) {
    assert.equal((await (await one()).PUT(req("PUT", "{}"), ctx({ id }))).status, 400, id);
    assert.equal((await (await retire()).POST(req("POST"), ctx({ id }))).status, 400, id);
  }
  for (const userId of ["", ".", "..", "a/b", "a?b"]) {
    assert.equal((await (await person()).PUT(req("PUT", "{}"), ctx({ userId }))).status, 400, userId);
  }
  assert.equal((await (await root()).POST(req("POST", "x".repeat(2000)))).status, 413);
  assert.equal(st.go.length, 0);
});

test("Go's refusal codes reach the browser", async () => {
  for (const [status, error] of [[409, "role_in_use"], [403, "mfa_required"], [404, "not_found"], [400, "invalid_capabilities"]] as const) {
    reset(() => Response.json({ error }, { status }));
    const r = await calls[2][3]();
    assert.deepEqual([r.status, (await r.json()).error], [status, error]);
  }
});

test("without the identity store that sign-in would read, custom roles are not available", async () => {
  process.env.IDENTITY_SOURCE = "legacy";
  try {
    for (const [, path, , call] of calls) {
      reset();
      assert.equal((await call()).status, 501, path);
      assert.equal(st.go.length, 0, path);
    }
  } finally {
    process.env.IDENTITY_SOURCE = "postgres";
  }
});
