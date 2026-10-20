/**
 * Admin MFA reset against the REAL users facade + users-go client, with a local
 * fake of the Go identity API (LOCAL evidence only; the real Go handler is covered by
 * the Go tests). Proves the wire call (action admin_disable, actor) and fail-closed
 * behaviour when Go is down.
 * Run: node --conditions react-server --import tsx --test lib/admin-mfa-reset.idtest.ts
 */
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";

const seen: Array<{ path: string; auth: string | undefined; body: Record<string, unknown> }> = [];
let mode: "ok" | "404" | "400" | "500" = "ok";
let server: http.Server;

before(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      seen.push({ path: req.url ?? "", auth: req.headers.authorization, body: raw ? JSON.parse(raw) : {} });
      const code = { ok: 200, "404": 404, "400": 400, "500": 500 }[mode];
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(code === 200 ? { ok: true } : { error: mode === "400" ? "actor_required" : "x" }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.SENTINEL_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.IDENTITY_SOURCE = "postgres";
  process.env.INTERNAL_SERVICE_KEY = "i".repeat(40);
  process.env.DEMO_ADMIN_PASSWORD ||= "x".repeat(16);
  process.env.SENTINEL_JIT_SECRET ||= "j".repeat(40);
  process.env.SESSION_SECRET ||= "s".repeat(40);
  process.env.BOOTSTRAP_RESET_TOKEN ||= "b".repeat(40);
});
after(() => { server.close(); });

test("adminResetMfa sends admin_disable with the acting admin and the internal key", async () => {
  mode = "ok"; seen.length = 0;
  const users = await import("./users");
  assert.equal(await users.adminResetMfa("u1", "admin@acme.test"), true);
  assert.equal(seen[0].path, "/api/internal/identity/user/mfa");
  assert.equal(seen[0].auth, `Internal ${"i".repeat(40)}`);
  assert.deepEqual(seen[0].body, { action: "admin_disable", id: "u1", actor: "admin@acme.test" });
});

test("Go 404 -> false; Go 4xx refusal is surfaced by code; Go 5xx -> IdentityUnavailableError", async () => {
  const users = await import("./users");
  mode = "404";
  assert.equal(await users.adminResetMfa("gone", "a@b.test"), false);
  mode = "400";
  await assert.rejects(() => users.adminResetMfa("u1", ""), /actor_required/);
  mode = "500";
  await assert.rejects(() => users.adminResetMfa("u1", "a@b.test"), (e: unknown) => (e as Error).name === "IdentityUnavailableError");
});

test("Go unreachable fails closed", async () => {
  const users = await import("./users");
  const saved = process.env.SENTINEL_API_URL;
  // GO_API is read at import time; a dead port is exercised by users-go.down.idtest.ts. Here: server closed mid-run.
  await new Promise<void>((r) => server.close(() => r()));
  try {
    await assert.rejects(() => users.adminResetMfa("u1", "a@b.test"), (e: unknown) => (e as Error).name === "IdentityUnavailableError");
  } finally {
    process.env.SENTINEL_API_URL = saved;
  }
});
