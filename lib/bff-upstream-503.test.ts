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
