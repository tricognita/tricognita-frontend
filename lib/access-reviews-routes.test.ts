// Route-handler tests for access reviews. The real handlers run; the Go API (fetch) and the session are replaced.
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

const admin = { email: "a@a.test", role: "ADMIN", tenantId: "t-a", mfa: true };
const ID = "4f9c1d2e-0000-4000-8000-000000000001";
const reset = (answer = () => Response.json({}), session: Record<string, unknown> | null = admin) =>
  Object.assign(st, { go: [], answer, session });
const req = (method: string, body?: string) => new Request("http://localhost/api/access-reviews", { method, body });
const ctx = <T>(p: T) => ({ params: Promise.resolve(p) });

const root = () => import("../app/api/access-reviews/route");
const one = () => import("../app/api/access-reviews/[id]/route");
const entry = () => import("../app/api/access-reviews/[id]/entries/[userId]/route");
const complete = () => import("../app/api/access-reviews/[id]/complete/route");
const csv = () => import("../app/api/access-reviews/[id]/export/route");

const calls: Array<[string, string, () => Promise<Response>]> = [
  ["GET", "/api/access-reviews", async () => (await root()).GET()],
  ["POST", "/api/access-reviews", async () => (await root()).POST(req("POST", '{"due_date":"2030-01-01"}'))],
  ["GET", `/api/access-reviews/${ID}`, async () => (await one()).GET(req("GET"), ctx({ id: ID }))],
  ["PUT", `/api/access-reviews/${ID}/entries/u1`, async () => (await entry()).PUT(req("PUT", '{"decision":"keep"}'), ctx({ id: ID, userId: "u1" }))],
  ["POST", `/api/access-reviews/${ID}/complete`, async () => (await complete()).POST(req("POST"), ctx({ id: ID }))],
];

test("an administrator is proxied to Go", async () => {
  for (const [method, path, call] of calls) {
    reset();
    assert.equal((await call()).status, 200, path);
    assert.deepEqual([st.go[0].method, st.go[0].url], [method, `http://go.test${path}`]);
  }
});

test("signed out or another role never reaches Go", async () => {
  for (const [session, status] of [[null, 401], [{ ...admin, role: "SECOPS" }, 403]] as const) {
    for (const [, path, call] of calls) {
      reset(undefined, session);
      assert.equal((await call()).status, status, path);
      assert.equal(st.go.length, 0);
    }
  }
});

test("ids that are not ids, and oversized bodies, never reach Go", async () => {
  reset();
  for (const id of ["", "..", "a/b", `${ID}x`]) {
    assert.equal((await (await one()).GET(req("GET"), ctx({ id }))).status, 400, id);
  }
  for (const userId of ["", ".", "..", "a/b", "a?b"]) {
    assert.equal((await (await entry()).PUT(req("PUT", "{}"), ctx({ id: ID, userId }))).status, 400, userId);
  }
  assert.equal((await (await root()).POST(req("POST", "x".repeat(2000)))).status, 413);
  assert.equal(st.go.length, 0);
});

test("the export is relayed as a file, and only as CSV", async () => {
  const call = async () => (await csv()).GET(req("GET"), ctx({ id: ID }));
  reset(() => new Response("email\na@a.test\n", { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="r.csv"' } }));
  const ok = await call();
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-disposition"), 'attachment; filename="r.csv"');
  assert.equal(await ok.text(), "email\na@a.test\n");
  reset(() => Response.json({ surprise: true }));
  assert.equal((await call()).status, 502);
  reset(() => Response.json({ error: "review_not_completed" }, { status: 409 }));
  assert.equal((await call()).status, 409);
});

test("Go's refusal codes reach the browser", async () => {
  for (const [status, error] of [[409, "last_admin"], [403, "cannot_review_own_access"], [404, "not_found"]] as const) {
    reset(() => Response.json({ error }, { status }));
    const r = await calls[3][2]();
    assert.deepEqual([r.status, (await r.json()).error], [status, error]);
  }
});

test("without the identity store that sign-in would read, reviews are not available", async () => {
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
