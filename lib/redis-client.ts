/**
 * lib/redis-client.ts — the one place an Upstash client is built.
 *
 * `@upstash/redis` has no request timeout of its own: with the defaults an unresponsive database holds the calling
 * request until the platform kills it, after up to five retries with exponential backoff. Every client here gets a
 * hard per-attempt timeout and one short retry. @upstash/redis 1.37.0 throws an aborted (timed-out) request at once and
 * retries only network errors, so a HANG costs one REDIS_TIMEOUT_MS (1.5 s by default) and a refused connection at
 * most 2 x REDIS_TIMEOUT_MS + 50 ms, before the caller sees an error and applies its own policy
 (revocation fails closed in production, see lib/token-store.ts). Dependency-free apart from the client itself,
 * so it is safe in the Edge runtime.
 */

import { Redis } from "@upstash/redis";

export const DEFAULT_REDIS_TIMEOUT_MS = 1500;
const MIN_TIMEOUT_MS = 100;
const MAX_TIMEOUT_MS = 10_000;

/** REDIS_TIMEOUT_MS if it is a whole number in [100, 10000]; anything else falls back to the default. */
export function redisTimeoutMs(env: Record<string, string | undefined> = process.env): number {
  const raw = env.REDIS_TIMEOUT_MS;
  if (!raw || !/^\d+$/.test(raw)) return DEFAULT_REDIS_TIMEOUT_MS;
  const n = Number(raw);
  return n >= MIN_TIMEOUT_MS && n <= MAX_TIMEOUT_MS ? n : DEFAULT_REDIS_TIMEOUT_MS;
}

export function makeRedis(url: string, token: string, env: Record<string, string | undefined> = process.env): Redis {
  const timeout = redisTimeoutMs(env);
  return new Redis({
    url,
    token,
    signal: () => AbortSignal.timeout(timeout),
    retry: { retries: 1, backoff: () => 50 },
  });
}
