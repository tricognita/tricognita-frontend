/**
 * lib/session-lifetime.ts — the absolute session lifetime (S3). Dependency-free and pure, so it is unit-tested
 * to the second and safe to import from the Edge runtime.
 *
 * A session starts at ORIGINAL AUTHENTICATION (password + second factor at sign-in) and ends
 * ABSOLUTE_SESSION_SECONDS later, however often its 7-day refresh token is rotated. The start time travels in the
 * signed refresh token as `at` and is copied unchanged on every rotation; it can only be reset by signing in again.
 * Everything issued from a rotation is capped at that deadline: the new refresh token's `exp`, the new access
 * token's `exp`, and the server-side refresh record's TTL.
 */

export const REFRESH_TTL_SECONDS = 7 * 24 * 60 * 60;
/** Founder decision 2026-10-27: 30 days from original authentication. */
export const ABSOLUTE_SESSION_SECONDS = 30 * 24 * 60 * 60;
/** A token claiming to have authenticated in the future is refused beyond this clock-skew allowance. */
export const FUTURE_SKEW_SECONDS = 60;

export type LifetimeCheck =
  | { ok: true; deadline: number }
  | { ok: false; reason: "missing_auth_time" | "future_auth_time" | "absolute_lifetime_exceeded"; deadline?: number };

/**
 * `now` is Unix seconds. The deadline is exclusive: at `at + limit` the session is over, one second earlier it is
 * not. A token without a usable `at` (issued by a build that predates this policy, or malformed) is refused, not
 * guessed at: it has to sign in again.
 */
export function checkAbsoluteLifetime(at: unknown, now: number, limit = ABSOLUTE_SESSION_SECONDS): LifetimeCheck {
  if (typeof at !== "number" || !Number.isSafeInteger(at) || at <= 0) return { ok: false, reason: "missing_auth_time" };
  if (at > now + FUTURE_SKEW_SECONDS) return { ok: false, reason: "future_auth_time" };
  const deadline = at + limit;
  if (now >= deadline) return { ok: false, reason: "absolute_lifetime_exceeded", deadline };
  return { ok: true, deadline };
}

/** Expiry for a token issued at `now` inside a session that authenticated at `at`: the normal TTL, capped. */
export function cappedExpiry(now: number, at: number, ttl: number, limit = ABSOLUTE_SESSION_SECONDS): number {
  return Math.min(now + ttl, at + limit);
}
