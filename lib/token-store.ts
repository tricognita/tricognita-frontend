/**
 * lib/token-store.ts — Redis-backed token state for high-assurance session security.
 *
 * Responsibilities:
 *   1. JTI revocation blacklist  — invalidate access tokens immediately on logout/compromise
 *   2. Refresh token registry    — rotating 7-day refresh tokens, one active per session
 *   3. Security event telemetry  — auth anomaly stream for SIEM/alerting
 *
 * Redis key schema:
 *   jti:rev:{jti}          → "1"               TTL = remaining access token life
 *   rtk:{sha256(token)}    → JSON(RefreshRecord) TTL = 7 days
 *   sess:{lineage id}      → HASH, one browser session for the "where you are signed in" list   TTL = 7 days
 *   user:sessions:{email}  → SET of session ids                                                 TTL = 7 days
 *                            (both are read and ended by the Go API, api/sessions.go)
 *   sec:events             → Redis LIST, capped at MAX_SEC_EVENTS
 */

import type { Redis } from "@upstash/redis";
import { makeRedis } from "./redis-client";

// Read lazily so the configuration is whatever the process has NOW (and tests can point the client at a fake
// server); the client itself is built once per URL/token pair.
function redisConfig(): { url: string; token: string } {
  return {
    url:   process.env.UPSTASH_REDIS_REST_URL   ?? process.env.KV_REST_API_URL   ?? "",
    token: process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN ?? "",
  };
}
function redisConfigured(): boolean {
  const c = redisConfig();
  return !!c.url && !!c.token;
}

let _redis: { key: string; client: Redis } | null = null;
function getRedis(): Redis {
  const c = redisConfig();
  if (!c.url || !c.token) {
    // No Redis configured: callers decide (revocation follows REVOCATION_FAIL_CLOSED; refresh answers 503).
    console.warn("[token-store] UPSTASH_REDIS_REST_URL not set — shared token state unavailable");
    throw new Error("redis_not_configured");
  }
  const key = `${c.url}\n${c.token}\n${process.env.REDIS_TIMEOUT_MS ?? ""}`;
  if (_redis?.key !== key) _redis = { key, client: makeRedis(c.url, c.token) };
  return _redis.client;
}

// ─── JTI Revocation ───────────────────────────────────────────────────────────

const JTI_PREFIX = "jti:rev:";

/**
 * Blacklist a JTI. Call on logout, forced session termination, or compromise detection.
 * TTL is set to the remaining life of the access token so the key self-cleans.
 */
// In-process revocation list. Redis is the shared source of truth across instances; this
// map makes revocation work at all when Redis is not configured (local development, a
// single instance) and makes it immediate on the instance that handled the logout even if
// Redis is slow or briefly down. It only ever ADDS revocations, so it cannot weaken the
// Redis check. Bounded: expired entries are dropped, and the oldest go first when full.
const MAX_LOCAL_REVOKED = 10_000;
const localRevoked = new Map<string, number>(); // jti -> expiry (ms since epoch)

function rememberLocally(jti: string, ttlSeconds: number, now = Date.now()): void {
  if (localRevoked.size >= MAX_LOCAL_REVOKED) {
    for (const [k, exp] of localRevoked) if (exp <= now) localRevoked.delete(k);
    while (localRevoked.size >= MAX_LOCAL_REVOKED) {
      const oldest = localRevoked.keys().next().value;
      if (oldest === undefined) break;
      localRevoked.delete(oldest);
    }
  }
  localRevoked.set(jti, now + ttlSeconds * 1000);
}

function revokedLocally(jti: string, now = Date.now()): boolean {
  const exp = localRevoked.get(jti);
  if (exp === undefined) return false;
  if (exp <= now) {
    localRevoked.delete(jti);
    return false;
  }
  return true;
}

/** Test seam: forget every locally remembered revocation. */
export function _resetLocalRevocations(): void {
  localRevoked.clear();
}

/**
 * Resolves true when the revocation reached the shared store (or no shared store is
 * configured, so the in-process list is the only one there is); rejects when Redis is
 * configured but could not be written, so the caller can say so. The local list is
 * written first in every case.
 */
export async function revokeJti(jti: string, remainingTtlSeconds: number): Promise<void> {
  const ttl = Math.max(remainingTtlSeconds, 1);
  rememberLocally(jti, ttl);
  if (!redisConfigured()) return; // no shared store configured: the local list is it
  await getRedis().set(`${JTI_PREFIX}${jti}`, "1", { ex: ttl });
}

/**
 * revocationFailClosed reports whether a token whose revocation status cannot be checked is REFUSED.
 *
 * Fails CLOSED by default, in every environment, matching the Go API (`os.Getenv("REVOCATION_FAIL_CLOSED") != "false"`):
 * only the exact string "false" opens the gate (a deliberate, visible choice, e.g. local development without Redis).
 * Unset, "true", "TRUE", "1" and typos are all closed. See HARDENING_REGISTER H3.
 */
export function revocationFailClosed(env: Record<string, string | undefined> = process.env): boolean {
  return env.REVOCATION_FAIL_CLOSED !== "false";
}

/**
 * Revocation status of an access-token jti:
 *   "revoked"     — on the local list or in Redis;
 *   "clear"       — Redis answered and it is not revoked;
 *   "unavailable" — it could not be checked (Redis not configured, down, timed out, quota exhausted, rejected the
 *                   request) AND the policy is fail closed. The caller refuses the request.
 * When the policy is fail open an unanswerable check is "clear", bounded by the 15-minute access-token lifetime.
 */
export type RevocationState = "revoked" | "clear" | "unavailable";

export async function checkJtiRevocation(jti: string, lineageId?: string): Promise<RevocationState> {
  const ids = lineageId ? [jti, lineageId] : [jti];
  if (ids.some((id) => revokedLocally(id))) return "revoked";
  const unanswerable: RevocationState = revocationFailClosed() ? "unavailable" : "clear";
  if (!redisConfigured()) return unanswerable;
  try {
    const found = await Promise.all(ids.map((id) => getRedis().get(`${JTI_PREFIX}${id}`)));
    // The key's EXISTENCE is the revocation. Do not compare the value: @upstash/redis auto-deserializes the stored
    // "1" into the number 1, and an earlier `v === "1"` therefore never matched (a Redis-recorded revocation was
    // invisible to every instance but the one that held it in memory).
    return found.every((v) => v === null || v === undefined) ? "clear" : "revoked";
  } catch {
    return unanswerable;
  }
}

/** True when the jti must be refused: revoked, or unverifiable under fail closed. */
export async function isJtiRevoked(jti: string): Promise<boolean> {
  return (await checkJtiRevocation(jti)) !== "clear";
}

// ─── Session list ─────────────────────────────────────────────────────────────

const LINEAGE_REVOCATION_SECONDS = 31 * 24 * 60 * 60; // outlives a session's absolute lifetime (30 days)

/**
 * The id of a browser session: it stays the same while the access token (jti) changes at every refresh, so ending the
 * session by this id stops every token of that sign-in. The Go API computes the same id (api/sessions.go).
 */
export async function sessionLineageId(tenantId: string, email: string, sat: number): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${tenantId}\n${email}\n${sat}`));
  return `s_${Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32)}`;
}

export interface SessionEntry { tenantId: string; email: string; sat: number; ip: string; ua: string; signedInAt: number }

/** Files a sign-in or a refresh in the person's own session list. Rejects when it cannot: an unlisted session could not be ended. */
export async function registerSession(s: SessionEntry): Promise<void> {
  const id = await sessionLineageId(s.tenantId, s.email, s.sat);
  const index = `user:sessions:${s.email}`;
  await getRedis().pipeline()
    .hset(`sess:${id}`, {
      sub: s.email, tenant: s.tenantId, ip: s.ip, ua: s.ua.slice(0, 200), sat: String(s.sat),
      issued_at: isoSeconds(s.signedInAt), last_seen: isoSeconds(Math.floor(Date.now() / 1000)),
    })
    .expire(`sess:${id}`, RTK_TTL)
    .sadd(index, id)
    .expire(index, RTK_TTL)
    .exec();
}

const isoSeconds = (sec: number) => new Date(sec * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");

/** Ends the whole sign-in, not only its current access token. */
export async function revokeSessionLineage(tenantId: string, email: string, sat: number): Promise<void> {
  const id = await sessionLineageId(tenantId, email, sat);
  await revokeJti(id, LINEAGE_REVOCATION_SECONDS);
  if (redisConfigured()) await getRedis().del(`sess:${id}`);
}

// ─── Refresh Tokens ───────────────────────────────────────────────────────────

export interface RefreshRecord {
  email: string;
  role:  string;
  tenantId: string;
  accessJti: string;  // the access token jti this refresh belongs to
  createdAt: number;  // unix seconds
  ip:   string;       // IP at time of issuance (for anomaly detection)
  ua:   string;       // User-Agent fingerprint (first 16 hex of SHA-256)
}

const RTK_TTL = 7 * 24 * 60 * 60; // 7 days in seconds

/**
 * Stable key for a refresh token: SHA-256 of the token itself.
 * We never store the raw token in Redis — only its hash.
 */
async function refreshTokenKey(token: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(token)
  );
  const hex = Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
  return `rtk:${hex}`;
}

/**
 * ttlSeconds caps the record's life at the session's absolute deadline (S3); it can only shorten the 7-day default.
 * Rejects when Redis cannot be written: a refresh token that is not in the store can never be redeemed.
 */
export async function storeRefreshToken(
  token: string,
  record: RefreshRecord,
  ttlSeconds: number = RTK_TTL,
): Promise<void> {
  const r   = getRedis();
  const key = await refreshTokenKey(token);
  await r.set(key, JSON.stringify(record), { ex: Math.max(1, Math.min(Math.floor(ttlSeconds), RTK_TTL)) });
}

/**
 * The record, or null when there is none (rotated away, revoked, expired). REJECTS when Redis cannot be asked
 * (outage, timeout, quota, not configured): that is "unavailable", not "not found", and the caller must say 503
 * rather than sign the user out. Either way nothing is rotated.
 */
export async function lookupRefreshToken(token: string): Promise<RefreshRecord | null> {
  const r   = getRedis();
  const key = await refreshTokenKey(token);
  const raw = await r.get<string>(key);
  if (!raw) return null;
  return JSON.parse(typeof raw === "string" ? raw : JSON.stringify(raw)) as RefreshRecord;
}

/**
 * Single-use consumption: true only for the ONE caller whose DEL actually removed the key (Redis DEL returns the
 * number of keys removed, and the removal is atomic). lookup-then-delete let several concurrent requests that
 * all found the token each rotate it; callers must gate issuing new tokens on this result.
 */
export async function consumeRefreshToken(token: string): Promise<boolean> {
  const r   = getRedis();
  const key = await refreshTokenKey(token);
  return (await r.del(key)) === 1;
}

export async function deleteRefreshToken(token: string): Promise<void> {
  const r   = getRedis();
  const key = await refreshTokenKey(token);
  await r.del(key);
}

// ─── Security Event Telemetry ─────────────────────────────────────────────────

export type SecurityEventType =
  | "login_success"
  | "login_failure"
  | "login_rate_limited"
  | "logout"
  | "token_revoked"
  | "jti_replay_attempt"     // same jti used twice after logout
  | "ua_mismatch"            // token used from different UA
  | "ip_change"              // token used from different IP
  | "refresh_rotated"
  | "refresh_invalid"
  | "mfa_failure"
  | "brute_force_detected"
  | "privilege_escalation_attempt";

export interface SecurityEvent {
  type:  SecurityEventType;
  email: string;
  tenantId?: string;
  ip:    string;
  ua:    string;
  ts:    string; // ISO 8601
  data?: Record<string, unknown>;
}

const MAX_SEC_EVENTS = 10_000;
const SEC_EVENTS_KEY = "sec:events";

/**
 * Push a security event to the Redis telemetry stream.
 * Capped at 10,000 entries (LTRIM). Fire-and-forget — never awaited by callers.
 */
export async function recordSecurityEvent(event: SecurityEvent): Promise<void> {
  try {
    const r = getRedis();
    await r.pipeline()
      .lpush(SEC_EVENTS_KEY, JSON.stringify(event))
      .ltrim(SEC_EVENTS_KEY, 0, MAX_SEC_EVENTS - 1)
      .exec();
  } catch {
    // Never fail auth flow due to telemetry errors
    console.error("[token-store] security event write failed", event.type);
  }
}

/**
 * Pull recent security events (for dashboard / SIEM export).
 * Returns newest-first.
 */
export async function getRecentSecurityEvents(limit = 100): Promise<SecurityEvent[]> {
  try {
    const r    = getRedis();
    const raws = await r.lrange<string>(SEC_EVENTS_KEY, 0, limit - 1);
    return raws.map(r => JSON.parse(typeof r === "string" ? r : JSON.stringify(r)) as SecurityEvent);
  } catch {
    return [];
  }
}
