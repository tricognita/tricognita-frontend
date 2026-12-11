import type { Role } from "./auth";
import { sessionVoidedByReset } from "./mfa-enrol";

/**
 * lib/refresh-policy.ts — what /api/auth/refresh may re-issue.
 *
 * Under IDENTITY_SOURCE=postgres a refresh token is not a standing grant: the account must still exist,
 * its second factor must not have been reset since the token was issued, and the new session carries the
 * account's CURRENT role, tenant, forced-password-change and forced-enrolment state (the route used to
 * re-issue every session with mustReset=false). A Go outage is "unavailable", never a sign-out and never
 * a rotation. Other identity sources keep the old behaviour. Pure and injectable so it is unit-tested.
 */

export interface RefreshProfile {
  role: Role;
  tenantId: string;
  mustReset: boolean;
  mfaEnrolRequired: boolean;
  /** Unix seconds; 0 = no reset on record. */
  sessionsValidAfter: number;
}

export interface RefreshInput {
  iat: number;
  /** The lineage's session authentication time (copied unchanged on every rotation). */
  sat?: number;
  role: Role;
  tenantId: string;
  mfa?: boolean;
}

export type RefreshDecision =
  | { kind: "unavailable" }
  | { kind: "revoked"; reason: "account_gone" | "session_voided_by_mfa_reset" }
  | { kind: "ok"; role: Role; tenantId: string; mustReset: boolean; mfaEnrol: boolean; mfa: boolean; notBefore: number };

export async function decideRefresh(
  token: RefreshInput,
  identitySource: string | undefined,
  getProfile: () => Promise<RefreshProfile | null>,
): Promise<RefreshDecision> {
  if (identitySource !== "postgres") {
    return { kind: "ok", role: token.role, tenantId: token.tenantId, mustReset: false, mfaEnrol: false, mfa: token.mfa === true, notBefore: 0 };
  }
  let profile: RefreshProfile | null;
  try {
    profile = await getProfile();
  } catch {
    return { kind: "unavailable" };
  }
  if (!profile) return { kind: "revoked", reason: "account_gone" };
  if (sessionVoidedByReset(token.iat, profile.sessionsValidAfter)) return { kind: "revoked", reason: "session_voided_by_mfa_reset" };
  // The Go contract compares the lineage's sat, not this token's iat, with the cut-off: a session that signed in
  // before a password write, MFA reset, role change or deactivation must not be renewed into a token Go accepts.
  if (token.sat === undefined || sessionVoidedByReset(token.sat, profile.sessionsValidAfter)) {
    return { kind: "revoked", reason: "session_voided_by_mfa_reset" };
  }
  const mfaEnrol = profile.mfaEnrolRequired === true;
  return {
    kind: "ok",
    role: profile.role,
    tenantId: profile.tenantId,
    mustReset: profile.mustReset === true,
    mfaEnrol,
    // A session that must enrol has not passed a second factor, whatever the old token said.
    mfa: mfaEnrol ? false : token.mfa === true,
    notBefore: profile.sessionsValidAfter,
  };
}
