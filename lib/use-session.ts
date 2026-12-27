/**
 * lib/use-session.ts — Central session hook
 *
 * Single SWR-backed hook that fetches /api/auth/me once (globally cached)
 * and exposes { role, email, tenantId, isLoading, isAuthenticated }.
 *
 * All dashboard components should use this instead of calling
 * /api/auth/me independently, to avoid redundant fetches and ensure
 * consistent role values across the app.
 */

"use client";

import { useEffect, useMemo } from "react";
import useSWR, { mutate } from "swr";
import type { Role } from "./auth";
import type { Plan } from "./rbac";
import { parseHeldRole, type HeldRole } from "./custom-roles";
import { nextSessionRetry } from "./session-state";

interface MeResponse {
  authenticated: boolean;
  email?: string;
  role?: Role;
  tenantId?: string;
  plan?: Plan;
  modules?: string[];
  customRole?: unknown;
  mfaEnabled?: boolean;
  mfaVerified?: boolean;
  /** A reset left a new authenticator to enrol before any other access. */
  mfaEnrolRequired?: boolean;
}

interface Session {
  role: Role | null;
  email: string | null;
  tenantId: string | null;
  plan: Plan | null;
  modules: string[] | null;
  /** The custom role this person holds, or null. */
  customRole: HeldRole | null;
  /** null until known. */
  mfaEnabled: boolean | null;
  /** This session was signed in with two-step verification, here or at the identity provider. */
  mfaVerified: boolean;
  /** True when the account must enrol a new authenticator before anything else. */
  mfaEnrolRequired: boolean;
  isLoading: boolean;
  isAuthenticated: boolean;
  /** True when the session lookup itself failed (5xx / unreachable). Distinct from a known role lacking a capability. */
  unavailable: boolean;
  /** Re-ask the identity service (used by the "Try again" button on the unavailable state). */
  retry: () => void;
}

const fetcher = async (url: string): Promise<MeResponse> => {
  const res = await fetch(url, { credentials: "same-origin" });
  if (!res.ok) {
    // Drop the reply: an unread one keeps its request open, and retries during an outage would use up the browser's connections.
    void res.body?.cancel().catch(() => {});
    // 401 = not authenticated — return safe default, don't throw
    if (res.status === 401) return { authenticated: false };
    throw new Error(`/api/auth/me returned ${res.status}`);
  }
  return res.json();
};

/**
 * useSession() — returns the current user's session.
 *
 * - `role` is null until the session is loaded.
 * - Never throws; 401 returns { authenticated: false, role: null }.
 * - SWR key "/api/auth/me" is shared globally — all components share one fetch.
 */
export function useSession(): Session {
  const { data, isLoading, error, mutate: revalidate } = useSWR<MeResponse>("/api/auth/me", fetcher, {
    // Not on every focus: a healthy session is not re-read each time the tab is touched (each read is a profile
    // lookup upstream). A FAILED lookup is retried on focus/visibility below.
    revalidateOnFocus: false,
    revalidateOnReconnect: true,
    dedupingInterval: 10_000,
    // Revalidate every 5 minutes to catch session expiry — no lower than this
    refreshInterval: 5 * 60_000,
    // D-3: a slow or failed lookup is retried (bounded, with backoff) instead of being left as the final answer.
    shouldRetryOnError: true,
    onErrorRetry: (_err, _key, _config, retry, { retryCount }) => {
      const delay = nextSessionRetry(retryCount);
      if (delay === null) return;
      setTimeout(() => void retry({ retryCount }), delay);
    },
  });

  // Retry when the user comes back to the tab, but only while the identity is unknown because the lookup failed.
  const failed = !data && !!error;
  useEffect(() => {
    if (!failed) return;
    const again = () => {
      if (document.visibilityState === "visible") void revalidate();
    };
    document.addEventListener("visibilitychange", again);
    window.addEventListener("focus", again);
    return () => {
      document.removeEventListener("visibilitychange", again);
      window.removeEventListener("focus", again);
    };
  }, [failed, revalidate]);

  // One object per answer, so the menu does not re-render for nothing.
  const customRole = useMemo(() => parseHeldRole(data?.customRole), [data?.customRole]);

  return {
    role: data?.authenticated && data?.role ? data.role : null,
    email: data?.email ?? null,
    tenantId: data?.tenantId ?? null,
    plan: data?.plan ?? null,
    modules: data?.modules ?? null,
    customRole,
    mfaEnabled: data?.authenticated ? (data.mfaEnabled ?? false) : null,
    mfaVerified: data?.authenticated === true && data.mfaVerified === true,
    mfaEnrolRequired: data?.authenticated === true && data.mfaEnrolRequired === true,
    isLoading,
    isAuthenticated: data?.authenticated === true,
    unavailable: failed,
    retry: () => { void mutate("/api/auth/me"); },
  };
}
