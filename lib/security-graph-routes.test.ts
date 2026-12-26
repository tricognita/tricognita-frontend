// Route-handler tests for the security graph, attack path and identity routes. The real handlers run; the Go API (fetch)
// and the session are replaced. Synthetic data only.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { apiRequiredRoles, roleMayCallApi } from "./api-authz";
import { PRODUCT_NAV } from "./product/navigation";

const nodeRequire = createRequire(join(process.cwd(), "package.json"));
const serverOnly = nodeRequire.resolve("server-only");
nodeRequire.cache[serverOnly] = { id: serverOnly, filename: serverOnly, loaded: true, exports: {}, children: [], paths: [] } as unknown as NodeModule;

process.env.SENTINEL_JIT_SECRET ??= "x".repeat(48);
process.env.SESSION_SECRET ??= "s".repeat(48);
process.env.SENTINEL_API_URL = "http://go.test";

const st = {
  session: null as null | Record<string, unknown>,
  minted: [] as Array<Record<string, unknown>>,
  go: [] as Array<{ url: string; method: string; body: string | undefined }>,
  answer: (): Response => Response.json({}),
};

mock.module("@/lib/auth", { namedExports: { verifySession: async () => st.session, sessionCookieName: () => "session" } });
mock.module("next/headers", { namedExports: { cookies: async () => ({ get: () => ({ value: "cookie" }) }) } });
mock.module("@/lib/jit-token", {
  namedExports: { getJitToken: async (c: Record<string, unknown>) => (st.minted.push(c), "JIT"), isJitSessionUnavailable: () => false },
});

globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
  st.go.push({ url: String(url), method: init.method ?? "GET", body: init.body as string | undefined });
  return st.answer();
}) as typeof fetch;

const admin = { email: "a@example.com", role: "ADMIN", tenantId: "t-a", mfa: true };
const reset = (answer: () => Response, session: Record<string, unknown> | null = admin) => Object.assign(st, { go: [], minted: [], answer, session });
const req = (path: string) => new Request(`http://bff.invalid${path}`);

const calls: Array<{ path: string; ok: object; run: (query?: string) => Promise<Response> }> = [
  { path: "/api/aws/security-graph", ok: { nodes: [] }, run: async (q = "") => (await import("../app/api/aws/security-graph/route")).GET(req(`/api/aws/security-graph${q}`)) },
  { path: "/api/aws/attack-paths", ok: { paths: [] }, run: async () => (await import("../app/api/aws/attack-paths/route")).GET() },
  { path: "/api/aws/identities", ok: { identities: [] }, run: async (q = "") => (await import("../app/api/aws/identities/route")).GET(req(`/api/aws/identities${q}`)) },
];

test("they are read by the same roles as cloud resources", () => {
  for (const c of calls) {
    assert.deepEqual(apiRequiredRoles(c.path), apiRequiredRoles("/api/cloud/resources"), c.path);
    for (const role of [null, "DESIGNER"]) assert.equal(roleMayCallApi(role, c.path), false, c.path);
  }
});

test("signed out never reaches the API; a signed-in call carries the session's tenant", async () => {
  for (const c of calls) {
    reset(() => Response.json(c.ok), null);
    assert.equal((await c.run()).status, 401, c.path);
    assert.equal(st.go.length, 0, c.path);
    reset(() => Response.json(c.ok));
    assert.equal((await c.run()).status, 200, c.path);
    assert.equal(st.minted[0].tenantId, "t-a", c.path);
    assert.equal(st.go[0].url, `http://go.test${c.path}`);
  }
});

test("refusals keep their status, failures are generic, and an incomplete answer is not a result", async () => {
  for (const c of calls) {
    for (const status of [400, 403, 404]) {
      reset(() => Response.json({ error: "no" }, { status }));
      assert.equal((await c.run()).status, status, c.path);
    }
    reset(() => Response.json({ error: "pq: secret internals" }, { status: 500 }));
    const failed = await c.run();
    assert.equal(failed.status, 500);
    assert.ok(!(await failed.text()).includes("internals"), c.path);
    reset(() => Response.json({}));
    assert.equal((await c.run()).status, 502, c.path);
  }
});

test("only known parameters are forwarded", async () => {
  reset(() => Response.json({ nodes: [] }));
  await calls[0].run("?q=a%26b&kind=role&node=n&depth=2&tenant_id=other");
  assert.equal(st.go[0].url, "http://go.test/api/aws/security-graph?q=a%26b&kind=role&node=n&depth=2");
  reset(() => Response.json({ identity: {} }));
  assert.equal((await calls[2].run("?id=x&tenant_id=other")).status, 200);
  assert.equal(st.go[0].url, "http://go.test/api/aws/identities?id=x");
});

test("both screens are in the menu, gated by what they read", () => {
  const items = PRODUCT_NAV.flatMap((s) => s.items);
  for (const [href, reads] of [["/dashboard/attack-paths", "/api/aws/attack-paths"], ["/dashboard/security-graph", "/api/aws/security-graph"]]) {
    const item = items.find((i) => i.href === href);
    assert.deepEqual([item?.reads, item?.capability], [reads, "viewCloudResources"], href);
  }
});
