import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";

const nodeRequire = createRequire(join(process.cwd(), "package.json"));
const serverOnly = nodeRequire.resolve("server-only");
nodeRequire.cache[serverOnly] = { id: serverOnly, filename: serverOnly, loaded: true, exports: {}, children: [], paths: [] } as unknown as NodeModule;
process.env.SENTINEL_JIT_SECRET ??= "x".repeat(48);
process.env.SESSION_SECRET ??= "s".repeat(48);
process.env.BOOTSTRAP_RESET_TOKEN ??= "b".repeat(32);
process.env.SENTINEL_API_URL ??= "http://127.0.0.1:1";
process.env.DEMO_ADMIN_PASSWORD ??= "d".repeat(16);

const load = () => import("./bff-upstream");

// A Go 503 (service_unavailable: the API's database is down) must reach the browser as 503, never as a 401
// that the client would treat as "signed out".
test("refusalFor passes an upstream 503 through as 503 with no upstream detail", async () => {
  const { refusalFor } = await load();
  const res = refusalFor(503, { error: "service_unavailable", detail: "dial tcp 10.0.0.1:5432: refused" });
  assert.equal(res.status, 503);
  const body = JSON.stringify(await res.json());
  assert.ok(!body.includes("10.0.0.1"));
});
test("refusalFor keeps a genuine upstream 401 as 401", async () => {
  const { refusalFor } = await load();
  assert.equal(refusalFor(401, { error: "session_revoked" }).status, 401);
});

// RL-2: the browser's retry needs the API's Retry-After, so the BFF must not drop it on a 429 (or a 503 that carries one).
test("interpretUpstream keeps Retry-After on an upstream 429 and 503, and adds no other upstream header", async () => {
  const { interpretUpstream } = await load();
  const s = { email: "a@b.c", tenantId: "t", role: "ADMIN" };
  const r429 = await interpretUpstream(
    new Response(JSON.stringify({ error: "rate_limited" }), { status: 429, headers: { "Retry-After": "1", "X-Secret": "no" } }), {}, s);
  assert.equal(r429.status, 429);
  assert.equal(r429.headers.get("Retry-After"), "1");
  assert.equal(r429.headers.get("X-Secret"), null);
  const r503 = await interpretUpstream(new Response("{}", { status: 503, headers: { "Retry-After": "3" } }), {}, s);
  assert.equal(r503.headers.get("Retry-After"), "3");
  const r404 = await interpretUpstream(new Response("{}", { status: 404, headers: { "Retry-After": "3" } }), {}, s);
  assert.equal(r404.headers.get("Retry-After"), null);
});
