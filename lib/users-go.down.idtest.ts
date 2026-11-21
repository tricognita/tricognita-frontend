/**
 * With the Go API unreachable, every identity operation must fail with
 * IdentityUnavailableError. None may fall back to another store, return a
 * default user, or report success. (Port 1 is never listening.)
 */
import test from "node:test";
import assert from "node:assert/strict";
import { asSession, startFakeRedis } from "./test-session-scope";

process.env.SENTINEL_API_URL = "http://127.0.0.1:1";
process.env.IDENTITY_SOURCE = "postgres";
process.env.INTERNAL_SERVICE_KEY = "i".repeat(40);
process.env.DEMO_ADMIN_PASSWORD ||= "x".repeat(16);
process.env.SENTINEL_JIT_SECRET ||= "j".repeat(40);
process.env.SESSION_SECRET ||= "s".repeat(40);
process.env.BOOTSTRAP_RESET_TOKEN ||= "b".repeat(40);
process.env.UPSTASH_REDIS_REST_TOKEN = "t".repeat(24);
const ADMIN = { email: "admin@acme.test", role: "ADMIN" as const, tenantId: "acme-corp", mfa: true };

test("identity fails closed when the Go API is down", async () => {
  // A REACHABLE Redis must not rescue identity: the session verifies (revocation answers "clear"), Go is dead, and
  // every operation still fails. Redis may only ever be asked the session-revocation GET, never an identity read.
  const redis = await startFakeRedis();
  process.env.UPSTASH_REDIS_REST_URL = redis.url;
  const users = await import("./users");
  const ic = await import("./identity-client");
  const ops: Array<[string, () => Promise<unknown>]> = [
    ["listUsers", () => users.listUsers()],
    ["findByEmail", () => users.findByEmail("a@test.invalid")],
    ["findById", () => users.findById("x")],
    ["inviteUser", () => users.inviteUser({ email: "a@test.invalid", name: "Aa Bb", role: "VIEWER" })],
    ["updateRole", () => users.updateRole("x", "ADMIN")],
    ["setStatus", () => users.setStatus("x", "active")],
    ["adminResetPassword", () => users.adminResetPassword("x", "a-long-enough-password")],
    ["changePassword", () => users.changePassword("a@test.invalid", "a", "b")],
    ["resetUserPassword", () => users.resetUserPassword("a@test.invalid", "a-long-enough-password")],
    ["touchLogin", () => users.touchLogin("a@test.invalid")],
  ];
  for (const [name, op] of ops) {
    await assert.rejects(() => asSession(ADMIN, op), (e: unknown) => (e as Error).name === "IdentityUnavailableError", `${name} must throw IdentityUnavailableError`);
  }
  await assert.rejects(() => ic.verifyViaGo("a@test.invalid", "pw"), "sign-in must not succeed with identity down");
  assert.ok(redis.commands.length > 0, "the session really was verified through Redis (the call reached Go, not an early refusal)");
  assert.ok(redis.commands.every((c) => c[0].toUpperCase() === "GET" && /jti|revok/i.test(c[1] ?? "")), `Redis served only revocation reads, saw: ${JSON.stringify(redis.commands.map((c) => c[0]))}`);
  await redis.close();
  await assert.rejects(() => users.registerUser({ email: "a@test.invalid", name: "Aa", password: "a-long-enough-password" }), /registration_unavailable/);
});
