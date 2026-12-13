import { checkLimit, recordFailure, clearOnSuccess } from "@/lib/rate-limit";

/**
 * Brute-force guard for the account-security code checks (POST /api/auth/mfa: confirm a new authenticator, or turn
 * two-step sign-in off). Sign-in already limits its code attempts (/api/auth/login). This route had no limit, so a
 * stolen session could guess the 6-digit code that turns MFA off: 3 valid codes per 30 s window out of 10^6.
 *
 * It uses the same sliding window as sign-in (lib/rate-limit.ts: 10 failures a minute, then a 5-minute lockout with
 * backoff, Redis-backed across instances). The key is per account, so another user's failures never lock you out.
 * Only refused codes count; a correct code clears the counter.
 */
export function mfaCodeLimitKey(email: string): string {
  return `mfa-code:${email.trim().toLowerCase()}`;
}

export type MfaAttempt<T extends string> = { limited: true; retryAfterSeconds: number } | { limited: false; result: T };

export async function withMfaCodeLimit<T extends "ok" | "invalid_code">(
  email: string,
  attempt: () => Promise<T>,
  now: () => number = Date.now,
): Promise<MfaAttempt<T>> {
  const key = mfaCodeLimitKey(email);
  const check = await checkLimit(key, now());
  if (!check.allowed) return { limited: true, retryAfterSeconds: check.retryAfterSeconds };
  const result = await attempt();
  if (result === "ok") await clearOnSuccess(key);
  else await recordFailure(key, now());
  return { limited: false, result };
}
