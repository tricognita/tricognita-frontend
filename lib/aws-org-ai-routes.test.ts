// Route-handler tests for the organization and AI asset routes. The real handlers run; the Go API (fetch) and the
// session are replaced. Synthetic data only.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { apiRequiredRoles, requiresFreshLiveness, roleMayCallApi } from "./api-authz";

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
const ID = "4f9c1d2e-0000-4000-8000-000000000001";
const ORG = `/api/credentials/aws/organization/${ID}`;
const reset = (answer: () => Response, session: Record<string, unknown> | null = admin) =>
  Object.assign(st, { go: [], minted: [], answer, session });
const ctx = (id = ID) => ({ params: Promise.resolve({ id }) });
const post = (body: string) => new Request(`http://bff.invalid${ORG}`, { method: "POST", body });

const org = () => import("../app/api/credentials/aws/organization/[id]/route");
const ai = () => import("../app/api/aws/ai-assets/route");

const calls: Array<{ name: string; ok: () => Response; run: () => Promise<Response> }> = [
  { name: "organization GET", ok: () => Response.json({ state: "NOT_ASSESSED" }), run: async () => (await org()).GET(new Request(`http://bff.invalid${ORG}`), ctx()) },
  { name: "organization POST", ok: () => Response.json({ results: [] }), run: async () => (await org()).POST(post('{"account_ids":["123456789012"]}'), ctx()) },
  { name: "ai-assets GET", ok: () => Response.json({ accounts: [], regions: [] }), run: async () => (await ai()).GET(new Request("http://bff.invalid/api/aws/ai-assets")) },
];

test("the organization is for administrators only, and checked against a fresh session", () => {
  for (const method of ["GET", "POST"]) {
    assert.deepEqual(apiRequiredRoles(ORG, method), ["ADMIN"]);
    for (const role of ["SECOPS", "SOC_LEAD", "CLOUD_ENGINEER", "AUDITOR", "VIEWER", "CLIENT", "DESIGNER", null]) {
      assert.equal(roleMayCallApi(role, ORG, method), false, `${method} ${role}`);
    }
    assert.equal(requiresFreshLiveness(ORG, method), true);
  }
});

test("AI assets are read by the same roles as cloud resources", () => {
  assert.deepEqual(apiRequiredRoles("/api/aws/ai-assets"), apiRequiredRoles("/api/cloud/resources"));
  assert.equal(roleMayCallApi(null, "/api/aws/ai-assets"), false);
  assert.equal(roleMayCallApi("DESIGNER", "/api/aws/ai-assets"), false);
});

test("signed out never reaches the API; a signed-in call carries the session's tenant", async () => {
  for (const c of calls) {
    reset(c.ok, null);
    assert.equal((await c.run()).status, 401, c.name);
    assert.equal(st.go.length, 0, c.name);
    reset(c.ok);
    assert.equal((await c.run()).status, 200, c.name);
    assert.equal(st.minted[0].tenantId, "t-a", c.name);
    assert.equal(st.minted[0].mfa, true, c.name);
  }
});

test("API refusals keep their code, failures are generic, and an incomplete answer is not a result", async () => {
  for (const c of calls) {
    for (const [status, error] of [[403, "mfa_required"], [404, "credential not found"], [409, "organization_not_assessed"]] as const) {
      reset(() => Response.json({ error }, { status }));
      const r = await c.run();
      assert.deepEqual([r.status, (await r.json()).error], [status, error], c.name);
    }
    reset(() => Response.json({ error: "pq: secret internals" }, { status: 500 }));
    const failed = await c.run();
    assert.equal(failed.status, 500);
    assert.ok(!(await failed.text()).includes("internals"), c.name);
    reset(() => Response.json({}));
    assert.equal((await c.run()).status, 502, c.name);
  }
});

test("only the account ids are forwarded, to the chosen connection", async () => {
  reset(() => Response.json({ results: [] }));
  await (await org()).POST(post('{"account_ids":["123456789012"],"tenant_id":"other"}'), ctx());
  assert.deepEqual(st.go[0], { url: `http://go.test${ORG}`, method: "POST", body: '{"account_ids":["123456789012"]}' });
});

test("bad ids and bad bodies never reach the API", async () => {
  reset(() => Response.json({ results: [] }));
  const many = JSON.stringify({ account_ids: Array.from({ length: 21 }, () => "123456789012") });
  for (const body of ["", "null", "{}", '{"account_ids":[]}', '{"account_ids":["12"]}', '{"account_ids":[123456789012]}', many]) {
    assert.equal((await (await org()).POST(post(body), ctx())).status, 400, body);
  }
  for (const id of ["", "..", "a/b"]) {
    assert.equal((await (await org()).GET(new Request("http://bff.invalid/x"), ctx(id))).status, 400, id);
    assert.equal((await (await org()).POST(post('{"account_ids":["123456789012"]}'), ctx(id))).status, 400, id);
  }
  assert.equal(st.go.length, 0);
});

test("only the account and region filters reach the inventory", async () => {
  reset(() => Response.json({ accounts: [], regions: [] }));
  await (await ai()).GET(new Request(`http://bff.invalid/api/aws/ai-assets?account=${ID}&region=us-east-1&tenant_id=other`));
  assert.equal(st.go[0].url, `http://go.test/api/aws/ai-assets?account=${ID}&region=us-east-1`);
});
