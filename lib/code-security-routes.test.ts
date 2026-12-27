// Route-handler tests for code scans. The real handlers run; the Go API (fetch) and the session are replaced.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { apiRequiredRoles, roleMayCallApi } from "./api-authz";
import { legacyDecision } from "./legacy-gate";
import { PRODUCT_NAV } from "./product/navigation";
import { MAX_UPLOAD_BYTES } from "./api/code-scans";

const nodeRequire = createRequire(join(process.cwd(), "package.json"));
const serverOnly = nodeRequire.resolve("server-only");
nodeRequire.cache[serverOnly] = { id: serverOnly, filename: serverOnly, loaded: true, exports: {}, children: [], paths: [] } as unknown as NodeModule;
process.env.SENTINEL_JIT_SECRET ??= "x".repeat(48);
process.env.SESSION_SECRET ??= "s".repeat(48);
process.env.SENTINEL_API_URL = "http://go.test";

const st = { session: null as null | Record<string, unknown>, go: [] as Array<{ url: string; body: unknown }>, answer: (): Response => Response.json({}) };
mock.module("@/lib/auth", { namedExports: { verifySession: async () => st.session, sessionCookieName: () => "session" } });
mock.module("next/headers", { namedExports: { cookies: async () => ({ get: () => ({ value: "cookie" }) }) } });
mock.module("@/lib/jit-token", { namedExports: { getJitToken: async () => "JIT", isJitSessionUnavailable: () => false } });
globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
  st.go.push({ url: String(url), body: init.body });
  return st.answer();
}) as typeof fetch;

const ID = "4f9c1d2e-0000-4000-8000-000000000001";
const scan = { id: ID, status: "complete", failed: 0, unknown: 0, files: [] };
const user = { email: "a@example.com", role: "SECOPS", tenantId: "t-a" };
const set = (session: typeof st.session, answer: () => Response) => Object.assign(st, { session, answer, go: [] });
const list = () => import("../app/api/code/scans/route");
const item = () => import("../app/api/code/scans/[id]/route");
const drift = () => import("../app/api/code/scans/[id]/drift/route");
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const post = (body: BodyInit, name = "a b.zip") => new Request(`http://bff.invalid/api/code/scans?${new URLSearchParams({ name })}`, { method: "POST", body });

test("reading is for the roles that read findings, scanning for those that operate; designers and strangers neither", () => {
  assert.deepEqual(apiRequiredRoles("/api/code/scans", "GET"), apiRequiredRoles("/api/findings", "GET"));
  assert.deepEqual(apiRequiredRoles("/api/code/scans", "POST"), ["ADMIN", "SECOPS", "SOC_LEAD", "DEVSECOPS"]);
  for (const role of ["DESIGNER", null]) assert.equal(roleMayCallApi(role, `/api/code/scans/${ID}`, "GET"), false);
  for (const role of ["VIEWER", "AUDITOR", "CLIENT"]) assert.equal(roleMayCallApi(role, "/api/code/scans", "POST"), false);
});

test("the bytes of the file reach the API unchanged", async () => {
  set(user, () => Response.json(scan, { status: 201 }));
  const bytes = new Uint8Array([0x50, 0x4b, 3, 4, 0, 255, 254]);
  const r = await (await list()).POST(post(bytes));
  assert.equal(r.status, 201);
  assert.equal(st.go[0].url, "http://go.test/api/code/scans?name=a+b.zip");
  assert.deepEqual(new Uint8Array(st.go[0].body as ArrayBuffer), bytes);
});

test("signed out, too large, a bad id and an incomplete answer never look like a result", async () => {
  set(null, () => Response.json(scan));
  assert.equal((await (await list()).POST(post("x"))).status, 401);
  assert.equal((await (await item()).GET(new Request("http://bff.invalid"), ctx(ID))).status, 401);
  assert.equal(st.go.length, 0);

  set(user, () => Response.json(scan));
  assert.equal((await (await list()).POST(post(new Uint8Array(MAX_UPLOAD_BYTES + 1)))).status, 413);
  assert.equal((await (await item()).GET(new Request("http://bff.invalid"), ctx("../x"))).status, 400);
  assert.equal((await (await drift()).GET(new Request("http://bff.invalid"), ctx("x"))).status, 400);
  assert.equal(st.go.length, 0);

  set(user, () => Response.json({}));
  for (const r of [await (await list()).GET(), await (await list()).POST(post("x")), await (await item()).GET(new Request("http://b.invalid"), ctx(ID)), await (await drift()).GET(new Request("http://b.invalid"), ctx(ID))]) {
    assert.equal(r.status, 502);
  }
  set(user, () => Response.json({ error: "not_found" }, { status: 404 }));
  assert.equal((await (await item()).GET(new Request("http://b.invalid"), ctx(ID))).status, 404);
});

test("bills of materials: only known filters are forwarded, a file is relayed as a file, a wrong type is not", async () => {
  const components = await import("../app/api/code/components/route");
  const exporter = await import("../app/api/code/sboms/[id]/export/route");
  set(user, () => Response.json({ components: [], total: 0, vulnerability_data: {} }));
  assert.equal((await components.GET(new Request("http://b.invalid/api/code/components?q=a&tenant_id=x"))).status, 200);
  assert.equal(st.go[0].url, "http://go.test/api/code/components?q=a");
  set(user, () => new Response("{}", { headers: { "Content-Type": "application/spdx+json", "Content-Disposition": "attachment" } }));
  const file = await exporter.GET(new Request("http://b.invalid/x?format=spdx"), ctx(ID));
  assert.deepEqual([file.status, file.headers.get("content-disposition"), st.go[0].url.endsWith("format=spdx")], [200, "attachment", true]);
  set(user, () => new Response("<html>", { headers: { "Content-Type": "text/html" } }));
  assert.equal((await exporter.GET(new Request("http://b.invalid/x"), ctx(ID))).status, 502);
});

test("the screen is in the menu, the old address leads to it, and API keys reach the same routes", async () => {
  const { matchV1Route } = await import("./v1-proxy"); // after the server-only stub above
  const nav = PRODUCT_NAV.flatMap((s) => s.items).find((i) => i.href === "/dashboard/code-security");
  assert.equal(nav?.reads, "/api/code/scans");
  assert.equal(legacyDecision(`/dashboard/code-security/${ID}`).kind, "allow");
  assert.deepEqual(legacyDecision("/dashboard/iac"), { kind: "redirect", to: "/dashboard/code-security" });
  assert.equal(matchV1Route("POST", ["code", "scans"]), "allow");
  assert.equal(matchV1Route("GET", ["code", "scans", ID, "drift"]), "allow");
  assert.equal(matchV1Route("POST", ["code", "scans", ID]), "method_not_allowed");
  assert.equal(matchV1Route("GET", ["code", "other"]), "not_found");
  assert.equal(matchV1Route("GET", ["code"]), "not_found");
  assert.equal(matchV1Route("POST", ["code", "sboms"]), "allow");
  assert.equal(matchV1Route("GET", ["code", "sboms", ID, "export"]), "allow");
  assert.equal(matchV1Route("GET", ["code", "components"]), "allow");
  assert.equal(matchV1Route("POST", ["code", "components"]), "method_not_allowed");
  assert.equal(matchV1Route("GET", ["code", "components", ID]), "not_found");
  assert.equal(matchV1Route("GET", ["code", "scans", ID, "files"]), "not_found");
});
