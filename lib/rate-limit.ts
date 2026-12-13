/**
 * lib/rate-limit.ts — Production-grade sliding window rate limiter
 *
 * Storage hierarchy:
 *   1. Upstash Redis (atomic sorted-set sliding window — works across Vercel instances)
 *   2. In-memory (single-instance fallback — good for dev, partial protection in prod)
 *
 * Login endpoint: 10 attempts per 60-second window, then 5-min lockout.
 * IP + email are checked independently (both must pass).
 * On lockout: exponential backoff applied to Retry-After header (1.5x, capped 1h).
 */

import { makeRedis } from "./redis-client";
import { resolveClientIp } from "./client-ip";

// ─── Redis client ─────────────────────────────────────────────────────────────
const redisUrl   = process.env.UPSTASH_REDIS_REST_URL   ?? process.env.KV_REST_API_URL   ?? "";
const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN ?? "";
// Bounded per-attempt timeout (lib/redis-client.ts): a hung Redis falls through to the in-memory limiter
// quickly instead of holding the request.
const redis = redisUrl && redisToken ? makeRedis(redisUrl, redisToken) : null;

// ─── Config ───────────────────────────────────────────────────────────────────
const WINDOW_MS   = 60 * 1000;        // 60s sliding window
const MAX_HITS    = 10;               // ≥10 req/min before lockout
const COOLDOWN_MS = 5 * 60 * 1000;    // 5 min lockout
const COOLDOWN_CAP_MS = 60 * 60 * 1000; // hard cap 1h regardless of backoff
const REDIS_PREFIX = "rl:v3:";        // bump prefix → invalidates legacy v2 lockouts

// ─── In-memory fallback ───────────────────────────────────────────────────────
// Bounded: while Redis is degraded every distinct key would otherwise stay in memory forever. Only failures create
// a bucket (checks never do), idle buckets are swept, and at the cap the oldest unblocked bucket is evicted first so
// flooding new keys cannot cheaply clear an active lockout.
type Bucket = { hits: number[]; blockedUntil: number };
const buckets = new Map<string, Bucket>();
export const MEMORY_BUCKET_CAP = 10_000;

function idle(b: Bucket, now: number): boolean {
  return b.blockedUntil <= now && b.hits.every(t => now - t >= WINDOW_MS);
}

function memoryBucket(key: string, now: number): Bucket {
  const existing = buckets.get(key);
  if (existing) return existing;
  if (buckets.size >= MEMORY_BUCKET_CAP) {
    for (const [k, b] of buckets) if (idle(b, now)) buckets.delete(k);
  }
  if (buckets.size >= MEMORY_BUCKET_CAP) {
    let victim: string | undefined;
    for (const [k, b] of buckets) {
      if (b.blockedUntil <= now) { victim = k; break; }
    }
    buckets.delete(victim ?? buckets.keys().next().value!);
  }
  const b: Bucket = { hits: [], blockedUntil: 0 };
  buckets.set(key, b);
  return b;
}

/** Test-only: number of in-memory buckets, and a reset. */
export function _memoryBucketCount(): number { return buckets.size; }
export function _resetMemoryBuckets(): void { buckets.clear(); }

export interface LimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
  remaining: number;
  backend: "redis" | "memory";
}

// ─── Redis sliding window (atomic pipeline) ────────────────────────────────────
// Uses sorted set: score=timestamp, member=timestamp+random (unique per hit).
// ZREMRANGEBYSCORE prunes old hits atomically before counting.
async function redisCheckAndRecord(
  key: string,
  record: boolean,
  now: number,
  maxHits: number = MAX_HITS,
): Promise<LimitResult> {
  const rKey   = `${REDIS_PREFIX}${key}`;
  const lockKey = `${REDIS_PREFIX}lock:${key}`;
  const windowStart = now - WINDOW_MS;
  const ttlSeconds  = Math.ceil(WINDOW_MS / 1000);

  // Check lockout first (fast path)
  const lockedUntil = await redis!.get<number>(lockKey);
  if (lockedUntil && lockedUntil > now) {
    const retryAfter = Math.ceil((lockedUntil - now) / 1000);
    return { allowed: false, retryAfterSeconds: retryAfter, remaining: 0, backend: "redis" };
  }

  if (record) {
    // Atomic: prune old, add current hit, count all
    const member = `${now}-${Math.random().toString(36).slice(2)}`;
    const [, , countRaw] = await redis!.pipeline()
      .zremrangebyscore(rKey, "-inf", windowStart)
      .zadd(rKey, { score: now, member })
      .zcard(rKey)
      .exec() as [unknown, unknown, number];

    await redis!.expire(rKey, ttlSeconds);
    const count = countRaw ?? 0;

    if (count > maxHits) {
      // Exponential backoff: lockout doubles each time (capped at 24h)
      const violations = Math.min(count - maxHits, 10);
      const backoffMs  = COOLDOWN_MS * Math.pow(1.5, violations - 1);
      const cappedMs   = Math.min(backoffMs, COOLDOWN_CAP_MS);
      await redis!.set(lockKey, now + cappedMs, { px: Math.ceil(cappedMs) });
      return { allowed: false, retryAfterSeconds: Math.ceil(cappedMs / 1000), remaining: 0, backend: "redis" };
    }
    return { allowed: true, retryAfterSeconds: 0, remaining: maxHits - count, backend: "redis" };
  } else {
    // Read-only check
    await redis!.zremrangebyscore(rKey, "-inf", windowStart);
    const count = (await redis!.zcard(rKey)) ?? 0;
    if (count >= maxHits) {
      return { allowed: false, retryAfterSeconds: Math.ceil(COOLDOWN_MS / 1000), remaining: 0, backend: "redis" };
    }
    return { allowed: true, retryAfterSeconds: 0, remaining: maxHits - count, backend: "redis" };
  }
}

// ─── Memory sliding window (fallback) ─────────────────────────────────────────
function memoryCheck(key: string, now: number, maxHits: number = MAX_HITS): LimitResult {
  const b = buckets.get(key);
  if (!b) return { allowed: true, retryAfterSeconds: 0, remaining: maxHits, backend: "memory" };
  if (b.blockedUntil > now) {
    return { allowed: false, retryAfterSeconds: Math.ceil((b.blockedUntil - now) / 1000), remaining: 0, backend: "memory" };
  }
  b.hits = b.hits.filter(t => now - t < WINDOW_MS);
  if (b.hits.length >= maxHits) {
    b.blockedUntil = now + COOLDOWN_MS;
    return { allowed: false, retryAfterSeconds: Math.ceil(COOLDOWN_MS / 1000), remaining: 0, backend: "memory" };
  }
  return { allowed: true, retryAfterSeconds: 0, remaining: maxHits - b.hits.length, backend: "memory" };
}

function memoryRecord(key: string, now: number): void {
  memoryBucket(key, now).hits.push(now);
}

function memoryClear(key: string): void {
  buckets.delete(key);
}

// ─── Public API ───────────────────────────────────────────────────────────────

/** Check if key is allowed. Does NOT record a hit — call recordFailure on failed auth. */
export async function checkLimit(key: string, now = Date.now(), maxHits: number = MAX_HITS): Promise<LimitResult> {
  if (redis) {
    try { return await redisCheckAndRecord(key, false, now, maxHits); } catch { /* fall through */ }
  }
  return memoryCheck(key, now, maxHits);
}

/** Record a failed attempt for this key. Triggers lockout at MAX_HITS. */
export async function recordFailure(key: string, now = Date.now(), maxHits: number = MAX_HITS): Promise<void> {
  if (redis) {
    try { await redisCheckAndRecord(key, true, now, maxHits); return; } catch { /* fall through */ }
  }
  // Memory fallback
  memoryRecord(key, now);
  memoryCheck(key, now, maxHits); // re-check to trigger lockout if threshold hit
}

/** Clear rate limit on successful auth (reward honest users). */
export async function clearOnSuccess(key: string): Promise<void> {
  if (redis) {
    try {
      await redis.pipeline()
        .del(`${REDIS_PREFIX}${key}`)
        .del(`${REDIS_PREFIX}lock:${key}`)
        .exec();
      return;
    } catch { /* fall through */ }
  }
  memoryClear(key);
}

/**
 * The client address used for rate-limit buckets, the stored refresh record and audit metadata. Forwarding headers
 * are honoured only when the request provably came through our proxy; see lib/client-ip.ts for the policy.
 */
export function clientIpFromHeaders(req: Request): string {
  return resolveClientIp(req.headers).ip;
}
