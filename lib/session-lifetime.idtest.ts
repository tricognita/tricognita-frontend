import { test } from "node:test";
import assert from "node:assert/strict";

process.env["DEMO_ADMIN_PASSWORD"] ||= "x".repeat(16);
process.env["SENTINEL_JIT_SECRET"] ||= "j".repeat(40);
process.env["SESSION_SECRET"] ||= "s".repeat(40);
process.env["BOOTSTRAP_RESET_TOKEN"] ||= "b".repeat(40);
process.env["SENTINEL_API_URL"] ||= "http://127.0.0.1:1";

const DAY = 86_400;
const ABS = 30 * DAY;

// S3: the signed tokens themselves. The pure policy is covered to the second in session-lifetime.test.ts; this
// file checks that auth.ts applies it when tokens are signed and read.
test("sign-in: a refresh token carries the original authentication time and the normal 7-day expiry", async () => {
  const auth = await import("./auth");
  const before = Math.floor(Date.now() / 1000);
  const p = await auth.verifyRefreshToken(await auth.signRefreshToken("a@x.test", "VIEWER", "t"));
  assert.ok(p);
  assert.ok(p.at !== undefined && p.at >= before && p.at <= before + 2, "at is the sign-in time");
  assert.equal(p.exp - p.iat, 7 * DAY);
});

test("rotation: the auth time is copied unchanged, and the new token never outlives at + 30 days", async () => {
  const auth = await import("./auth");
  const now = Math.floor(Date.now() / 1000);
  const at = now - 28 * DAY; // 2 days of the session left
  const rotated = await auth.verifyRefreshToken(await auth.signRefreshToken("a@x.test", "VIEWER", "t", false, 0, at));
  assert.ok(rotated);
  assert.equal(rotated.at, at, "rotation must not move the original authentication time");
  assert.equal(rotated.exp, at + ABS, "7 days from now would be day 35: it is capped at day 30");

  const young = await auth.verifyRefreshToken(await auth.signRefreshToken("a@x.test", "VIEWER", "t", false, 0, now - DAY));
  assert.ok(young);
  assert.equal(young.exp - young.iat, 7 * DAY, "a young session keeps the full 7 days");
});

test("rotation chain: many rotations keep the same auth time and the deadline never moves", async () => {
  const auth = await import("./auth");
  const at = Math.floor(Date.now() / 1000) - 10 * DAY;
  let at0: number | undefined;
  for (let i = 0; i < 5; i++) {
    const p = await auth.verifyRefreshToken(await auth.signRefreshToken("a@x.test", "VIEWER", "t", false, 0, at0 ?? at));
    assert.ok(p && p.at !== undefined);
    at0 ??= p.at;
    assert.equal(p.at, at);
    assert.ok(p.exp <= at + ABS);
  }
});

test("a token whose session has used up its lifetime cannot be signed at all (second lock behind the route's check)", async () => {
  const auth = await import("./auth");
  const now = Math.floor(Date.now() / 1000);
  await assert.rejects(() => auth.signRefreshToken("a@x.test", "VIEWER", "t", false, 0, now - ABS), /session_lifetime_exceeded/);
  await assert.rejects(() => auth.signRefreshToken("a@x.test", "VIEWER", "t", false, 0, now - ABS - DAY), /session_lifetime_exceeded/);
  await auth.signRefreshToken("a@x.test", "VIEWER", "t", false, 0, now - ABS + 5); // 5 seconds left: still signable
});

test("access token: its expiry is capped at the session deadline, never past it", async () => {
  const auth = await import("./auth");
  const now = Math.floor(Date.now() / 1000);
  const near = await auth.verifySession(await auth.signSession("a@x.test", "VIEWER", "t", "", false, false, false, 0, now + 120), "", false);
  assert.ok(near);
  assert.equal(near.exp, now + 120, "2 minutes to the deadline: the access token lives 2 minutes, not 15");
  const far = await auth.verifySession(await auth.signSession("a@x.test", "VIEWER", "t", "", false, false, false, 0, now + 10 * DAY), "", false);
  assert.ok(far);
  assert.equal(far.exp - now, 15 * 60, "far from the deadline: the normal 15 minutes");
  const plain = await auth.verifySession(await auth.signSession("a@x.test", "VIEWER", "t"), "", false);
  assert.ok(plain && plain.exp - now >= 15 * 60 - 1 && plain.exp - now <= 15 * 60 + 1);
});

test("a tampered refresh token (payload or signature edited) does not verify, so `at` cannot be rewritten", async () => {
  const auth = await import("./auth");
  const t = await auth.signRefreshToken("a@x.test", "VIEWER", "t", false, 0, Math.floor(Date.now() / 1000) - 25 * DAY);
  const [payload, sig] = t.split(".");
  const obj = JSON.parse(Buffer.from(payload, "base64url").toString()) as Record<string, unknown>;
  obj["at"] = Math.floor(Date.now() / 1000); // pretend the session is brand new
  obj["exp"] = (obj["exp"] as number) + 100 * DAY;
  const forged = `${Buffer.from(JSON.stringify(obj)).toString("base64url")}.${sig}`;
  assert.equal(await auth.verifyRefreshToken(forged), null);
  assert.equal(await auth.verifyRefreshToken(`${payload}.${sig.slice(0, -2)}AA`), null);
  assert.ok(await auth.verifyRefreshToken(t));
});

test("verifySessionOutcome: says why there is no session, and a revoked or unverifiable jti is not a session", async () => {
  const auth = await import("./auth");
  const store = await import("./token-store");
  const keepUrl = process.env["UPSTASH_REDIS_REST_URL"], keepTok = process.env["UPSTASH_REDIS_REST_TOKEN"], keepFc = process.env["REVOCATION_FAIL_CLOSED"];
  delete process.env["UPSTASH_REDIS_REST_URL"]; delete process.env["UPSTASH_REDIS_REST_TOKEN"];
  try {
    const tok = await auth.signSession("a@x.test", "VIEWER", "t");
    assert.equal((await auth.verifySessionOutcome(undefined)).reason, "invalid");
    assert.equal((await auth.verifySessionOutcome("garbage")).reason, "invalid");

    process.env["REVOCATION_FAIL_CLOSED"] = "false"; // no shared store, fail open: the session is good
    assert.ok((await auth.verifySessionOutcome(tok)).session);

    process.env["REVOCATION_FAIL_CLOSED"] = "true"; // no shared store, fail closed: refused, and the reason says why
    const closed = await auth.verifySessionOutcome(tok);
    assert.equal(closed.session, null);
    assert.equal(closed.reason, "revocation_unavailable");
    assert.equal(await auth.verifySession(tok), null, "verifySession keeps the same security outcome");

    const jti = (await auth.verifySessionOutcome(tok, "", false)).session!.jti;
    await store.revokeJti(jti, 60);
    process.env["REVOCATION_FAIL_CLOSED"] = "false";
    assert.equal((await auth.verifySessionOutcome(tok)).reason, "revoked");
  } finally {
    store._resetLocalRevocations();
    if (keepUrl !== undefined) process.env["UPSTASH_REDIS_REST_URL"] = keepUrl;
    if (keepTok !== undefined) process.env["UPSTASH_REDIS_REST_TOKEN"] = keepTok;
    if (keepFc === undefined) delete process.env["REVOCATION_FAIL_CLOSED"]; else process.env["REVOCATION_FAIL_CLOSED"] = keepFc;
  }
});
