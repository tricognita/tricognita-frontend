/**
 * Pure rules for the session hook and the app shell (D-3). Kept free of React so they are unit tested directly.
 *
 * A failed or slow identity lookup (/api/auth/me) must never leave the shell showing a role-less navigation (only the
 * entries every role has) as if that were the user's real menu. Until the role is known the shell shows a loading or
 * retry state; the hook retries a bounded number of times with backoff, and again when the tab becomes visible.
 */

export const SESSION_RETRY_MAX = 5;
const BASE_MS = 1_000;
const CAP_MS = 15_000;

/** Delay before retry number `attempt` (0-based): 1 s, 2 s, 4 s, 8 s, 15 s. Deterministic apart from the injected jitter. */
export function sessionRetryDelayMs(attempt: number, jitter: () => number = Math.random): number {
  const base = Math.min(CAP_MS, BASE_MS * 2 ** Math.max(0, attempt));
  return Math.round(base * (0.85 + 0.3 * jitter())); // +-15 %, so tabs do not retry in lockstep
}

/** null = stop retrying (budget spent); the user can still press "Try again" or return to the tab. */
export function nextSessionRetry(attempt: number, jitter?: () => number): number | null {
  return attempt >= SESSION_RETRY_MAX ? null : sessionRetryDelayMs(attempt, jitter);
}

export type ShellIdentity = "loading" | "ready" | "unavailable" | "signed-out";

/**
 * ready       the role is known: render the navigation the role is entitled to.
 * loading     the first lookup is in flight: render a placeholder.
 * unavailable the lookup failed (5xx / unreachable) and no role is known: say so, offer retry. NOT a role-less menu.
 * signed-out  the server answered "not authenticated" (the edge normally redirects before this renders).
 */
export function shellIdentity(s: { role: string | null; isLoading: boolean; unavailable: boolean; isAuthenticated: boolean }): ShellIdentity {
  if (s.role) return "ready";
  if (s.unavailable) return "unavailable";
  if (s.isLoading) return "loading";
  if (s.isAuthenticated) return "unavailable"; // authenticated but no usable role: never final
  return "signed-out";
}
