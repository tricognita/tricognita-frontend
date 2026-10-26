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
 *   sec:events             → Redis LIST, capped at MAX_SEC_EVENTS
 */

import { Redis } from "@upstash/redis";

const redisUrl   = process.env.UPSTASH_REDIS_REST_URL   ?? process.env.KV_REST_API_URL   ?? "";
const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN ?? "";

// Fail loud on startup if Redis is not configured — this module requires it.
// In dev, set UPSTASH_REDIS_REST_URL=redis://localhost:6379 or skip module import.
let _redis: Redis | null = null;
function getRedis(): Redis {
  if (_redis) return _redis;
  if (!redisUrl || !redisToken) {
    // Graceful degradation: no Redis = no revocation (insecure but non-crashing).
    // Log a warning so the operator knows.
    console.warn("[token-store] UPSTASH_REDIS_REST_URL not set — JTI revocation DISABLED");
    throw new Error("redis_not_configured");
  }
  _redis = new Redis({ url: redisUrl, token: redisToken });
  return _redis;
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
  if (!redisUrl || !redisToken) return; // no shared store configured: the local list is it
  await getRedis().set(`${JTI_PREFIX}${jti}`, "1", { ex: ttl });
}

/**
 * revocationFailClosed reports whether revocation should fail CLOSED when Redis
 * is unavailable. Default false (fail open — preserve availability and current
 * behaviour). Set REVOCATION_FAIL_CLOSED=true to prefer security over
 * availability: a token that cannot be checked is treated as revoked. Strict
 * parse — only the exact string "true" enables it, so a typo can never silently
 * weaken the control. See docs HARDENING_REGISTER H3.
 */
function revocationFailClosed(): boolean {
  return process.env.REVOCATION_FAIL_CLOSED === "true";
}

/**
 * Returns true if the JTI has been revoked. Fast path: Redis GET.
 * On Redis failure the result is governed by REVOCATION_FAIL_CLOSED:
 *   - unset / not "true" (default): returns FALSE (fail open — token allowed
 *     through, bounded by the 15-min access-token TTL). Preserves prior behaviour.
 *   - "true": returns TRUE (fail closed — an un-checkable token is treated as
 *     revoked and rejected). Prefers security over availability.
 */
export async function isJtiRevoked(jti: string): Promise<boolean> {
  if (revokedLocally(jti)) return true;
  // No shared store to ask: governed by the same switch as a Redis outage (default fail open, bounded by the
  // access-token lifetime; REVOCATION_FAIL_CLOSED=true rejects what cannot be checked).
  if (!redisUrl || !redisToken) return revocationFailClosed();
  try {
    const r = getRedis();
    const v = await r.get(`${JTI_PREFIX}${jti}`);
    return v === "1";
  } catch {
    // Redis unavailable: fail open by default; fail closed when opted in.
    return revocationFailClosed();
  }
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

export async function storeRefreshToken(
  token: string,
  record: RefreshRecord
): Promise<void> {
  const r   = getRedis();
  const key = await refreshTokenKey(token);
  await r.set(key, JSON.stringify(record), { ex: RTK_TTL });
}

export async function lookupRefreshToken(token: string): Promise<RefreshRecord | null> {
  try {
    const r   = getRedis();
    const key = await refreshTokenKey(token);
    const raw = await r.get<string>(key);
    if (!raw) return null;
    return JSON.parse(typeof raw === "string" ? raw : JSON.stringify(raw)) as RefreshRecord;
  } catch {
    return null;
  }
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
