/**
 * POST /api/auth/refresh — Rotate refresh token, issue new access token.
 *
 * This route is PUBLIC at the edge (lib/api-authz.ts): by the time a refresh is needed the access cookie has
 * expired, so there is no session to gate on. It therefore authenticates and protects itself, in this order:
 *   0. Origin allow-list (own check; the middleware runs the same one first) and a per-IP / per-account
 *      failure rate limit (429 + Retry-After).
 *   1. Validate HMAC signature + expiry on the incoming refresh token.
 *   2. ABSOLUTE LIFETIME (S3): the token's `at` (original authentication time, copied unchanged on every
 *      rotation) + 30 days is a hard deadline; rotation never extends it. Tokens without `at` are refused.
 *   3. The token must still be in the Redis registry (replay / revoked / already rotated). Redis unreachable is
 *      503, never "not found" and never a rotation.
 *   4. Postgres identity: the account must still exist and not be voided (lib/refresh-policy.ts); a Go outage is
 *      503.
 *   5. Single-use rotation: the new token is stored FIRST (an outage here burns nothing), then the old token is
 *      consumed with an atomic DEL; only the caller whose DEL removed the key is answered with new cookies, every
 *      concurrent or replayed caller is refused and its stored token removed.
 *   6. New access + refresh tokens are capped at the session's deadline.
 *
 * Cookie path: /api/auth (HttpOnly, SameSite=Strict) so sign-out and password change can delete it too.
 */

import { cookies } from "next/headers";
import {
  signSession,
  signRefreshToken,
  verifyRefreshToken,
  sessionCookieName,
  sessionCookieOptions,
  refreshCookieName,
  refreshCookieOptions,
} from "@/lib/auth";
import {
  checkJtiRevocation,
  lookupRefreshToken,
  registerSession,
  sessionLineageId,
  storeRefreshToken,
  deleteRefreshToken,
  consumeRefreshToken,
  recordSecurityEvent,
} from "@/lib/token-store";
import { checkLimit, recordFailure, clientIpFromHeaders } from "@/lib/rate-limit";
import { getProfileViaGo } from "@/lib/identity-client";
import { decideRefresh } from "@/lib/refresh-policy";
import { legacyRefreshCookieClear } from "@/lib/session-clear";
import { buildAllowedOrigins, isOriginAllowed } from "@/lib/csrf-origins";
import { ABSOLUTE_SESSION_SECONDS, REFRESH_TTL_SECONDS, checkAbsoluteLifetime, cappedExpiry } from "@/lib/session-lifetime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_ORIGINS = buildAllowedOrigins();
const NO_STORE = { "Cache-Control": "no-store" };
// Failures per minute before a 5-minute lockout. Sized above what one honest browser can produce (a few tabs
// racing one rotation yield a handful of refusals) and far below anything useful for abuse.
const IP_MAX_FAILURES = 30;
const ACCT_MAX_FAILURES = 20;

export async function POST(req: Request): Promise<Response> {
  // ── Step 0: Origin (own check, not only the middleware's) and failure rate limit ─────────────────────────────
  if (!isOriginAllowed(req.headers.get("origin"), ALLOWED_ORIGINS)) {
    return Response.json({ error: "bad_origin" }, { status: 403, headers: NO_STORE });
  }
  const ip    = clientIpFromHeaders(req);
  const ua    = req.headers.get("user-agent") ?? "";
  const ipKey = `refresh:ip:${ip}`;
  const gate  = await checkLimit(ipKey, Date.now(), IP_MAX_FAILURES);
  if (!gate.allowed) {
    return Response.json({ error: "rate_limited" }, { status: 429, headers: { ...NO_STORE, "Retry-After": String(gate.retryAfterSeconds) } });
  }
  // Every refusal below counts against the caller; successful rotations do not (honest users are never throttled).
  const refuse = async (body: Record<string, unknown>, status: number, email?: string): Promise<Response> => {
    await recordFailure(ipKey, Date.now(), IP_MAX_FAILURES);
    if (email) await recordFailure(`refresh:acct:${email.toLowerCase()}`, Date.now(), ACCT_MAX_FAILURES);
    return Response.json(body, { status, headers: NO_STORE });
  };

  const jar   = await cookies();
  const token = jar.get(refreshCookieName())?.value;
  if (!token) return refuse({ error: "no_refresh_token" }, 401);

  // ── Step 1: Validate HMAC + expiry ──────────────────────────────────────────
  const payload = await verifyRefreshToken(token);
  if (!payload) return refuse({ error: "invalid_refresh_token" }, 401);

  const acct = await checkLimit(`refresh:acct:${payload.email.toLowerCase()}`, Date.now(), ACCT_MAX_FAILURES);
  if (!acct.allowed) {
    return Response.json({ error: "rate_limited" }, { status: 429, headers: { ...NO_STORE, "Retry-After": String(acct.retryAfterSeconds) } });
  }

  // ── Step 2: Absolute session lifetime ────────────────────────────────────────
  const nowSec = Math.floor(Date.now() / 1000);
  const life = checkAbsoluteLifetime(payload.at, nowSec);
  if (!life.ok) {
    await deleteRefreshToken(token).catch(() => {}); // best effort; the signed token is dead either way
    recordSecurityEvent({
      type:  "refresh_invalid",
      email: payload.email,
      ip, ua,
      ts: new Date().toISOString(),
      data: { reason: life.reason, jti: payload.jti },
    }).catch(() => {});
    return refuse({ error: "session_lifetime_exceeded", reason: life.reason }, 401, payload.email);
  }
  const deadline = life.deadline;

  // ── Step 3: Verify token exists in Redis (replay / reuse detection) ──────────
  let record;
  try {
    record = await lookupRefreshToken(token);
  } catch {
    return Response.json({ error: "refresh_unavailable" }, { status: 503, headers: { ...NO_STORE, "Retry-After": "5" } });
  }
  // The person ended this session from another device (Account security): its refresh token ends with it.
  if (record && payload.sat !== undefined) {
    const state = await checkJtiRevocation(payload.jti, await sessionLineageId(payload.tenantId, payload.email, payload.sat));
    if (state === "unavailable") {
      return Response.json({ error: "refresh_unavailable" }, { status: 503, headers: { ...NO_STORE, "Retry-After": "5" } });
    }
    if (state === "revoked") {
      await deleteRefreshToken(token).catch(() => {});
      return refuse({ error: "session_revoked" }, 401, payload.email);
    }
  }
  if (!record) {
    // Token was already rotated or revoked — this is a replay attempt
    recordSecurityEvent({
      type:  "refresh_invalid",
      email: payload.email,
      ip, ua,
      ts: new Date().toISOString(),
      data: { reason: "token_not_in_store", jti: payload.jti },
    }).catch(() => {});
    return refuse({ error: "refresh_token_expired" }, 401, payload.email);
  }

  // ── Step 4: Postgres identity — the account must still exist, must not have had its second
  // factor reset since this token was issued, and the new session carries its CURRENT flags
  // (lib/refresh-policy.ts). A Go outage is a 503, not a sign-out; nothing is rotated.
  const decision = await decideRefresh(payload, process.env.IDENTITY_SOURCE, async () => {
    const p = await getProfileViaGo(payload.email);
    return p && { role: p.role, tenantId: p.tenantId, mustReset: p.mustReset, mfaEnrolRequired: p.mfaEnrolRequired, sessionsValidAfter: p.sessionsValidAfter };
  });
  if (decision.kind === "unavailable") {
    return Response.json({ error: "identity_unavailable" }, { status: 503, headers: NO_STORE });
  }
  if (decision.kind === "revoked") {
    await deleteRefreshToken(token).catch(() => {});
    recordSecurityEvent({
      type:  "refresh_invalid",
      email: payload.email,
      ip, ua,
      ts: new Date().toISOString(),
      data: { reason: decision.reason, jti: payload.jti },
    }).catch(() => {});
    return refuse({ error: "session_revoked" }, 401, payload.email);
  }
  const { role, tenantId, mustReset, mfaEnrol, mfa, notBefore } = decision;

  // ── Anomalous IP change: logged, allowed (set to reject for strict IP binding) ──────────────────────────────
  if (record.ip && record.ip !== ip) {
    recordSecurityEvent({
      type:  "ip_change",
      email: payload.email,
      ip, ua,
      ts: new Date().toISOString(),
      data: { original_ip: record.ip, new_ip: ip },
    }).catch(() => {});
  }

  // ── Step 5: Single-use rotation ──────────────────────────────────────────────
  // Tokens carry the ORIGINAL authentication time and are capped at the deadline. The lineage's sat is copied
  // unchanged into both tokens (and from the access token into every JIT token): re-stamping it here would let a
  // session born before a Go cut-off be renewed into one that Go accepts.
  const lineageSat = payload.sat;
  if (lineageSat === undefined) {
    await deleteRefreshToken(token).catch(() => {});
    return refuse({ error: "session_revoked" }, 401, payload.email);
  }
  let newRefreshToken: string;
  try {
    newRefreshToken = await signRefreshToken(payload.email, role, tenantId, mfa, notBefore, payload.at, lineageSat);
  } catch {
    // The account's session cut-off (notBefore) is at or past this session's deadline: nothing can be issued.
    await deleteRefreshToken(token).catch(() => {});
    return refuse({ error: "session_lifetime_exceeded", reason: "absolute_lifetime_exceeded" }, 401, payload.email);
  }
  const newAccessToken  = await signSession(payload.email, role, tenantId, ua, mustReset, mfa, mfaEnrol, notBefore, deadline, lineageSat);

  // Store the new token first: if Redis is down here nothing has been consumed and the caller can simply retry.
  try {
    await storeRefreshToken(newRefreshToken, {
      email:     payload.email,
      role,
      tenantId,
      accessJti: "",
      createdAt: nowSec,
      ip, ua: ua.slice(0, 200),
    }, cappedExpiry(nowSec, payload.at as number, REFRESH_TTL_SECONDS) - nowSec);
    await registerSession({ tenantId, email: payload.email, sat: lineageSat, ip, ua, signedInAt: payload.at as number });
  } catch {
    return Response.json({ error: "refresh_unavailable" }, { status: 503, headers: { ...NO_STORE, "Retry-After": "5" } });
  }

  // Only the request whose DEL removed the old key may answer with the new cookies. Everything that also found the
  // token in step 3 (concurrent requests, a replay racing the owner) is refused and its stored token removed.
  let consumed = false;
  try {
    consumed = await consumeRefreshToken(token);
  } catch {
    await deleteRefreshToken(newRefreshToken).catch(() => {});
    return Response.json({ error: "refresh_unavailable" }, { status: 503, headers: { ...NO_STORE, "Retry-After": "5" } });
  }
  if (!consumed) {
    await deleteRefreshToken(newRefreshToken).catch(() => {});
    recordSecurityEvent({
      type:  "refresh_invalid",
      email: payload.email,
      ip, ua,
      ts: new Date().toISOString(),
      data: { reason: "concurrent_or_replayed", jti: payload.jti },
    }).catch(() => {});
    return refuse({ error: "refresh_token_expired" }, 401, payload.email);
  }

  recordSecurityEvent({
    type:  "refresh_rotated",
    email: payload.email,
    tenantId: payload.tenantId,
    ip, ua,
    ts: new Date().toISOString(),
    data: { old_jti: payload.jti, session_deadline: deadline, absolute_seconds: ABSOLUTE_SESSION_SECONDS },
  }).catch(() => {});

  const headers = new Headers({ "Content-Type": "application/json", ...NO_STORE });
  headers.append("Set-Cookie", `${sessionCookieName()}=${newAccessToken}; ${sessionCookieOptions()}`);
  headers.append("Set-Cookie", `${refreshCookieName()}=${newRefreshToken}; ${refreshCookieOptions()}`);
  headers.append("Set-Cookie", legacyRefreshCookieClear());
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
}
