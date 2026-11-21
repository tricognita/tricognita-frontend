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

import { asSession, withoutSession, startFakeRedis } from "./test-session-scope";

let fakeRedis: { url: string; close: () => Promise<void> };

const ADMIN = { email: "admin@acme.test", role: "ADMIN" as const, tenantId: "acme-corp", mfa: true };
const seen: Array<{ path: string; auth: string | undefined; body: Record<string, unknown>; acting?: string; actingTenant?: string }> = [];
let mode: "ok" | "404" | "400" | "500" = "ok";
let server: http.Server;

before(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      seen.push({
        path: req.url ?? "", auth: req.headers.authorization, body: raw ? JSON.parse(raw) : {},
        acting: req.headers["x-acting-token"] as string | undefined, actingTenant: req.headers["x-acting-tenant"] as string | undefined,
      });
      const code = { ok: 200, "404": 404, "400": 400, "500": 500 }[mode];
      res.writeHead(code, { "content-type": "application/json" });
      res.end(JSON.stringify(code === 200 ? { ok: true } : { error: mode === "400" ? "actor_required" : "x" }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  process.env.SENTINEL_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // verifySession checks JTI revocation in Redis and fails closed without it: give it a real (local) answer.
  fakeRedis = await startFakeRedis();
  process.env.UPSTASH_REDIS_REST_URL = fakeRedis.url;
  process.env.UPSTASH_REDIS_REST_TOKEN = "t".repeat(24);
  process.env.IDENTITY_SOURCE = "postgres";
  process.env.INTERNAL_SERVICE_KEY = "i".repeat(40);
  process.env.DEMO_ADMIN_PASSWORD ||= "x".repeat(16);
  process.env.SENTINEL_JIT_SECRET ||= "j".repeat(40);
  process.env.SESSION_SECRET ||= "s".repeat(40);
  process.env.BOOTSTRAP_RESET_TOKEN ||= "b".repeat(40);
});
after(async () => { server.close(); await fakeRedis.close(); });

test("adminResetMfa sends admin_disable with the acting admin and the internal key", async () => {
  mode = "ok"; seen.length = 0;
  const users = await import("./users");
  assert.equal(await asSession(ADMIN, () => users.adminResetMfa("u1", "admin@acme.test")), true);
  assert.equal(seen[0].path, "/api/internal/identity/user/mfa");
  assert.equal(seen[0].auth, `Internal ${"i".repeat(40)}`);
  assert.deepEqual(seen[0].body, { action: "admin_disable", id: "u1", actor: "admin@acme.test" });
  // Acting-token contract: the call carries the session-bound token and the session's own tenant (never request input).
  assert.ok(seen[0].acting && seen[0].acting.split(".").length === 3, "an acting token (JWT) is sent");
  assert.equal(seen[0].actingTenant, "acme-corp");
  const claims = JSON.parse(Buffer.from(seen[0].acting!.split(".")[1], "base64url").toString());
  assert.equal(claims.typ, "acting");
  assert.equal(claims.aud, "tricognita-identity");
  assert.equal(claims.tenant_id, "acme-corp");
  assert.equal(claims.sub, "admin@acme.test");
});

test("no session: the acting call fails closed and never reaches Go", async () => {
  seen.length = 0; mode = "ok";
  const users = await import("./users");
  await assert.rejects(() => withoutSession(() => users.adminResetMfa("u1", "admin@acme.test")), (e: unknown) => (e as Error).name === "IdentityUnavailableError");
  assert.equal(seen.length, 0, "no request may be sent without a verified session");
});

test("Go 404 -> false; Go 4xx refusal is surfaced by code; Go 5xx -> IdentityUnavailableError", async () => {
  const users = await import("./users");
  mode = "404";
  assert.equal(await asSession(ADMIN, () => users.adminResetMfa("gone", "a@b.test")), false);
  mode = "400";
  await assert.rejects(() => asSession(ADMIN, () => users.adminResetMfa("u1", "")), /actor_required/);
  mode = "500";
  await assert.rejects(() => asSession(ADMIN, () => users.adminResetMfa("u1", "a@b.test")), (e: unknown) => (e as Error).name === "IdentityUnavailableError");
});

test("Go unreachable fails closed", async () => {
  const users = await import("./users");
  const saved = process.env.SENTINEL_API_URL;
  // GO_API is read at import time; a dead port is exercised by users-go.down.idtest.ts. Here: server closed mid-run.
  await new Promise<void>((r) => server.close(() => r()));
  try {
    await assert.rejects(() => asSession(ADMIN, () => users.adminResetMfa("u1", "a@b.test")), (e: unknown) => (e as Error).name === "IdentityUnavailableError");
  } finally {
    process.env.SENTINEL_API_URL = saved;
  }
});
