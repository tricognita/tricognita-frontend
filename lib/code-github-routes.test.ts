// Route-handler tests for the GitHub connection. The real handlers run; the Go API (fetch) and the session are replaced.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { apiRequiredRoles, roleMayCallApi } from "./api-authz";
import { checkLabel, connectReturn, githubError, mayOverride } from "./api/code-github";
import { ApiError } from "./api/client";
import { PRODUCT_NAV } from "./product/navigation";

const nodeRequire = createRequire(join(process.cwd(), "package.json"));
const serverOnly = nodeRequire.resolve("server-only");
nodeRequire.cache[serverOnly] = { id: serverOnly, filename: serverOnly, loaded: true, exports: {}, children: [], paths: [] } as unknown as NodeModule;
process.env.SENTINEL_JIT_SECRET ??= "x".repeat(48);
process.env.SESSION_SECRET ??= "s".repeat(48);
process.env.SENTINEL_API_URL = "http://go.test";

const st = { session: null as null | Record<string, unknown>, go: [] as Array<{ url: string; init: RequestInit }>, answer: (): Response => Response.json({}) };
mock.module("@/lib/auth", { namedExports: { verifySession: async () => st.session, sessionCookieName: () => "session" } });
mock.module("next/headers", { namedExports: { cookies: async () => ({ get: () => ({ value: "cookie" }) }) } });
mock.module("@/lib/jit-token", { namedExports: { getJitToken: async () => "JIT", isJitSessionUnavailable: () => false } });
globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
  st.go.push({ url: String(url), init });
  return st.answer();
}) as typeof fetch;

const admin = { email: "a@example.com", role: "ADMIN", tenantId: "t-a", mfa: true };
const set = (session: typeof st.session, answer: () => Response) => Object.assign(st, { session, answer, go: [] });
const webhook = async (body: BodyInit, headers: Record<string, string>) =>
  (await import("../app/api/integrations/github/webhook/route")).POST(new Request("http://bff.invalid/api/integrations/github/webhook", { method: "POST", body, headers }));

test("everyone who reads findings reads the connection; only an administrator changes it", () => {
  assert.deepEqual(apiRequiredRoles("/api/code/github", "GET"), apiRequiredRoles("/api/findings", "GET"));
  for (const [path, method] of [["connect", "POST"], ["policy", "PUT"], ["installations/5", "DELETE"], ["installations/5/runners", "POST"], ["pull-requests/x/override", "POST"]]) {
    assert.deepEqual(apiRequiredRoles(`/api/code/github/${path}`, method), ["ADMIN"], path);
  }
  assert.equal(roleMayCallApi("SECOPS", "/api/code/github/policy", "PUT"), false);
  assert.equal(roleMayCallApi("SECOPS", "/api/code/scans", "POST"), true);
  assert.ok(JSON.stringify(PRODUCT_NAV).includes("/dashboard/code-security/github"));
});

test("a webhook reaches the API byte for byte, with nothing of a session", async () => {
  set(admin, () => Response.json({ result: "queued" }, { status: 202 }));
  const bytes = new TextEncoder().encode('{ "a" :  "\u00e9" }\n');
  const signature = `sha256=${"a".repeat(64)}`;
  const r = await webhook(bytes, { "x-hub-signature-256": signature, "x-github-event": "ping", "x-github-delivery": "d1", cookie: "session=1", authorization: "Bearer x" });
  assert.equal(r.status, 202);
  assert.equal(st.go[0].url, "http://go.test/api/webhooks/github");
  assert.deepEqual(new Uint8Array(st.go[0].init.body as ArrayBuffer), bytes);
  assert.deepEqual(st.go[0].init.headers, { "Content-Type": "application/json", "X-Hub-Signature-256": signature, "X-GitHub-Event": "ping", "X-GitHub-Delivery": "d1" });
});

test("a webhook without a signature or too large is refused here; a refusal of the API stays a refusal", async () => {
  set(null, () => Response.json({ error: "invalid_signature" }, { status: 401 }));
  for (const s of ["", "sha1=00", "sha256=00"]) assert.equal((await webhook("{}", { "x-hub-signature-256": s })).status, 401);
  const ok = { "x-hub-signature-256": `sha256=${"0".repeat(64)}` };
  assert.equal((await webhook(new Uint8Array(1024 * 1024 + 1), ok)).status, 413);
  assert.equal(st.go.length, 0);
  assert.equal((await webhook("{}", ok)).status, 401);
  st.answer = () => { throw new Error("down"); };
  assert.equal((await webhook("{}", ok)).status, 502);
});

test("signed out, a bad id and an incomplete answer never look like a result", async () => {
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
  const overview = () => import("../app/api/code/github/route");
  const runners = () => import("../app/api/code/github/installations/[id]/runners/route");
  set(null, () => Response.json({}));
  assert.equal((await (await overview()).GET()).status, 401);
  assert.equal(st.go.length, 0);
  set(admin, () => Response.json({ configured: true }));
  assert.equal((await (await overview()).GET()).status, 502);
  set(admin, () => Response.json({}));
  assert.equal((await (await runners()).POST(new Request("http://bff.invalid"), ctx("../x"))).status, 404);
  assert.equal(st.go.length, 0);
  assert.equal((await (await runners()).POST(new Request("http://bff.invalid"), ctx("5"))).status, 502);
  const policy = await import("../app/api/code/github/policy/route");
  set(admin, () => Response.json({ error: "version_conflict" }, { status: 409 }));
  assert.equal((await policy.PUT(new Request("http://bff.invalid", { method: "PUT", body: "{}" }))).status, 409);
  assert.equal((await policy.PUT(new Request("http://bff.invalid", { method: "PUT", body: "x".repeat(17_000) }))).status, 413);
});

test("a check that is not finished or not complete is never called clean", () => {
  const label = (status: string, conclusion: string | null, by: string | null = null) => checkLabel({ status, conclusion, overridden_by: by } as never);
  assert.equal(label("done", "success"), "Nothing blocked");
  for (const [s, c] of [["queued", null], ["publishing", null], ["failed", "neutral"], ["done", "neutral"], ["done", "action_required"], ["failed", "action_required"], ["superseded", "success"]] as const) {
    assert.notEqual(label(s, c), "Nothing blocked", `${s} ${c}`);
  }
  assert.match(label("done", "neutral", "a@example.com"), /administrator/);
  assert.equal(mayOverride({ status: "done", conclusion: "failure" }), true);
  assert.equal(mayOverride({ status: "done", conclusion: "success" }), false);
  assert.equal(mayOverride({ status: "publishing", conclusion: "failure" }), false);
});

test("only a complete return from GitHub offers to finish, and refusals are explained", () => {
  const state = "a".repeat(64);
  assert.deepEqual(connectReturn(new URLSearchParams({ state, code: "c", installation_id: "5" })), { state, code: "c", installation: 5 });
  for (const p of [{}, { state, code: "c" }, { state: "x", code: "c", installation_id: "5" }, { state, code: "c", installation_id: "-5" }]) {
    assert.equal(connectReturn(new URLSearchParams(p as Record<string, string>)), null);
  }
  assert.match(githubError(new ApiError(403, "x", "mfa_required")), /two-step/);
  assert.match(githubError(new Error("x")), /could not be completed/);
});
