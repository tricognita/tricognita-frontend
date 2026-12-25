import { sessionVoidedByReset } from "@/lib/mfa-enrol";
import { resolveGoApi } from "@/lib/go-api-url";
import { withOriginAuth } from "@/lib/origin-auth";
import { retryWithinBudget } from "@/lib/retry-budget";
import { parseHeldRole, type HeldRole } from "@/lib/custom-roles";

/**
 * lib/session-live.ts: is a verified session cookie still the account's CURRENT session?
 *
 * Under IDENTITY_SOURCE=postgres the edge calls this for every authenticated API request. The Go data routes
 * already refuse a voided session (the JIT token carries `sat`), but the BFF identity routes (user list, user
 * update, password and MFA resets, account, usage, admin consoles) talk to Go with the service key and never
 * present a per-request token, so without this a demoted, deactivated or password-reset administrator's old
 * cookie kept every one of those powers until it expired (up to 15 minutes). The decision is pure and
 * injectable; the lookup is cached for a couple of seconds per account and concurrent lookups share one call.
 * Runs in the Edge middleware: it must not import node:crypto or "server-only" modules (hence go-api-url.ts).
 */

export interface LiveProfile {
  role: string;
  /** Unix seconds; 0 = no cut-off on record. */
  sessionsValidAfter: number;
  /** The account's CURRENT module grant: null = no list stored (an ADMIN is never restricted; others get nothing). */
  modules?: string[] | null;
  /** The custom role that narrows the built-in one; absent = none. */
  customRole?: HeldRole;
}

export type Liveness = "live" | "revoked" | "unavailable";

export interface SessionFacts {
  email: string;
  role: string;
  iat: number;
}

/** null profile = the account is gone or deactivated. */
export function decideLive(session: SessionFacts, profile: LiveProfile | null): Liveness {
  if (!profile) return "revoked";
  if (sessionVoidedByReset(session.iat, profile.sessionsValidAfter)) return "revoked";
  // A role change voids sessions in Go; this catches a role that drifted by any other route.
  if (profile.role !== session.role) return "revoked";
  return "live";
}

// Ordinary reads may use a verdict this old. Anything that changes state, or exposes admin data, asks afresh
// (requiresFreshLiveness), and the Go data routes enforce the session cut-off themselves, so a demotion or an MFA
// reset reaches ordinary reads within TTL_MS at most. Hard ceiling 15 s (PERF-1): each lookup costs seconds upstream.
export const TTL_MS = 10_000;
const MAX_ENTRIES = 5_000;
type Entry = { at: number; profile: LiveProfile | null };
const cache = new Map<string, Entry>();
const inflight = new Map<string, Promise<LiveProfile | null>>();

/** Test seam. */
export function _resetSessionLiveCache(): void {
  cache.clear();
  inflight.clear();
}

/** A missing deployment setting: retrying cannot fix it. */
export class ProfileConfigError extends Error {}

/** An upstream answer that is not a success; `status` lets the retry policy tell a booting machine from a refusal. */
export class ProfileUpstreamError extends Error {
  constructor(public readonly status: number) {
    super(`identity profile upstream ${status}`);
  }
}

/** Retry only what a cold or briefly unavailable machine produces: timeouts, connection failures, 502/503/504. */
export function profileErrorRetryable(err: unknown): boolean {
  if (err instanceof ProfileUpstreamError) return err.status === 502 || err.status === 503 || err.status === 504;
  if (err instanceof ProfileConfigError) return false;
  return true; // AbortError/TimeoutError and fetch's network TypeError
}

/** Total time one liveness lookup may take; single attempts are capped at 8 s (the previous whole deadline). */
export const PROFILE_BUDGET_MS = 20_000;
const PROFILE_ATTEMPT_MS = 8_000;

async function fetchProfileOnce(email: string, timeoutMs: number): Promise<LiveProfile | null> {
  const key = process.env.INTERNAL_SERVICE_KEY;
  if (!key) throw new ProfileConfigError("INTERNAL_SERVICE_KEY not configured");
  const goApi = resolveGoApi();
  const url = `${goApi}/api/internal/auth/profile?email=${encodeURIComponent(email)}`;
  // Edge runtime: carry the origin header explicitly as well as via instrumentation.ts, so a Fly-side
  // CLOUDFLARE_SHARED_SECRET never blocks the session-liveness check.
  const res = await fetch(url, withOriginAuth(url, {
    method: "GET",
    headers: { Authorization: `Internal ${key}` },
    signal: AbortSignal.timeout(timeoutMs),
  }, goApi));
  if (res.status === 404) return null;
  if (!res.ok) throw new ProfileUpstreamError(res.status);
  return parseLiveProfile((await res.json()) as Record<string, unknown>);
}

/** The profile body (also what getProfileViaGo reads) as a LiveProfile; null = the account is not active. */
export function parseLiveProfile(d: Record<string, unknown>): LiveProfile | null {
  if (typeof d.status === "string" && d.status !== "" && d.status !== "active") return null;
  const modules = Array.isArray(d.modules) && d.modules.every((m) => typeof m === "string") ? (d.modules as string[]) : null;
  const customRole = parseHeldRole(d.custom_role);
  return { role: String(d.role ?? ""), sessionsValidAfter: Number(d.sessions_valid_after ?? 0) || 0, modules, ...(customRole && { customRole }) };
}

/**
 * /api/auth/me decides liveness from the profile it has to read anyway (PERF-1): the edge skips its own lookup for it,
 * so one request is one upstream profile call, not two. The route applies decideLive to that profile.
 */
export function livenessDecidedByHandler(pathname: string): boolean {
  return pathname === "/api/auth/me";
}

async function fetchProfile(email: string): Promise<LiveProfile | null> {
  return retryWithinBudget((timeoutMs) => fetchProfileOnce(email, timeoutMs), {
    budgetMs: PROFILE_BUDGET_MS,
    perAttemptMs: PROFILE_ATTEMPT_MS,
    maxAttempts: 3,
    delayMs: 500,
    isRetryable: profileErrorRetryable,
  });
}

/**
 * fresh: decide from a lookup started by this request, never from the cache or a lookup already in flight (which may
 * have begun before a demotion or reset committed). The result still refreshes the cache for ordinary requests.
 */
export async function sessionLiveness(
  session: SessionFacts,
  lookup: (email: string) => Promise<LiveProfile | null> = fetchProfile,
  now: number = Date.now(),
  opts: { fresh?: boolean } = {},
): Promise<Liveness> {
  return (await liveCheck(session, lookup, now, opts)).liveness;
}

/** Same decision as sessionLiveness, plus the profile it was based on (for the module check): one lookup, not two. */
export async function liveCheck(
  session: SessionFacts,
  lookup: (email: string) => Promise<LiveProfile | null> = fetchProfile,
  now: number = Date.now(),
  opts: { fresh?: boolean } = {},
): Promise<{ liveness: Liveness; profile: LiveProfile | null }> {
  const k = session.email.toLowerCase();
  const hit = cache.get(k);
  // A custom role is never answered from the cache: an edit applies to the holder's next request.
  if (!opts.fresh && hit && !hit.profile?.customRole && now - hit.at < TTL_MS) return { liveness: decideLive(session, hit.profile), profile: hit.profile };
  let p = opts.fresh ? undefined : inflight.get(k);
  if (!p) {
    const own: Promise<LiveProfile | null> = lookup(session.email).finally(() => {
      if (inflight.get(k) === own) inflight.delete(k);
    });
    p = own;
    inflight.set(k, own);
  }
  try {
    const profile = await p;
    // An absent or deactivated account is not cached: only a positive, current profile is reused.
    if (!profile) { cache.delete(k); return { liveness: decideLive(session, profile), profile }; }
    if (cache.size >= MAX_ENTRIES) cache.clear();
    // A slow lookup that began before a newer one must not overwrite the newer answer with older state.
    const prev = cache.get(k);
    if (!prev || prev.at <= now) cache.set(k, { at: now, profile });
    return { liveness: decideLive(session, profile), profile };
  } catch {
    return { liveness: "unavailable", profile: null }; // never cached: the next request asks again
  }
}
