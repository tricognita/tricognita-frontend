/**
 * Go answers 503 {"error":"mfa_unavailable"} when IDENTITY_MFA_KEYS is not configured. The BFF must still treat it as
 * an outage (IdentityUnavailableError: fail closed for every caller), but keep Go's code so the MFA route can report
 * "not configured" instead of a generic identity outage. Synthetic local server; no secrets.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { asSession, startFakeRedis } from "./test-session-scope";

const ME = { email: "a@test.invalid", role: "VIEWER" as const, tenantId: "acme-corp" };

test("a Go 503 mfa_unavailable stays an outage but is recognisable; other 5xx are not", async () => {
  let reply: { status: number; body: string } = { status: 503, body: JSON.stringify({ error: "mfa_unavailable" }) };
  const srv = createServer((_req, res) => { res.writeHead(reply.status, { "Content-Type": "application/json" }); res.end(reply.body); });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const port = (srv.address() as AddressInfo).port;
  const redis = await startFakeRedis(); // the session's JTI-revocation check is real and fails closed without Redis
  process.env.UPSTASH_REDIS_REST_URL = redis.url;
  process.env.UPSTASH_REDIS_REST_TOKEN = "t".repeat(24);
  process.env.SENTINEL_API_URL = `http://127.0.0.1:${port}`;
  process.env.IDENTITY_SOURCE = "postgres";
  process.env.INTERNAL_SERVICE_KEY = "i".repeat(40);
  process.env.DEMO_ADMIN_PASSWORD ||= "x".repeat(16);
  process.env.SENTINEL_JIT_SECRET ||= "j".repeat(40);
  process.env.SESSION_SECRET ||= "s".repeat(40);
  process.env.BOOTSTRAP_RESET_TOKEN ||= "b".repeat(40);
  try {
    const go = await import("./users-go");
    await assert.rejects(asSession(ME, () => go.mfaBegin("a@test.invalid")), (e: unknown) => go.isIdentityUnavailable(e) && go.isMfaKeyUnavailable(e));
    await assert.rejects(asSession(ME, () => go.mfaConfirm("a@test.invalid", "123456")), (e: unknown) => go.isMfaKeyUnavailable(e));

    reply = { status: 503, body: JSON.stringify({ error: "identity_unavailable" }) };
    await assert.rejects(asSession(ME, () => go.mfaBegin("a@test.invalid")), (e: unknown) => go.isIdentityUnavailable(e) && !go.isMfaKeyUnavailable(e));
    reply = { status: 500, body: "<html>oops</html>" };
    await assert.rejects(asSession(ME, () => go.mfaBegin("a@test.invalid")), (e: unknown) => go.isIdentityUnavailable(e) && !go.isMfaKeyUnavailable(e));
    // A body field that is not a short code is never carried.
    reply = { status: 503, body: JSON.stringify({ error: "x".repeat(200) }) };
    await assert.rejects(asSession(ME, () => go.mfaBegin("a@test.invalid")), (e: unknown) => go.isIdentityUnavailable(e) && (e as { goError?: string }).goError === undefined);
  } finally {
    srv.close();
    await redis.close();
  }
});
