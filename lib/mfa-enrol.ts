/**
 * lib/mfa-enrol.ts — dependency-free rules for a session that must enrol a new
 * authenticator (after an administrator or break-glass MFA reset) and for a
 * session voided by an MFA reset. Shared by middleware.ts (edge), the auth
 * routes (node) and the tests, so there is exactly one definition.
 *
 * An "enrolment-only" session is minted when Go says mfa_enrol_required: the
 * password was right but no second factor exists. It may enrol one, see who it
 * is, and sign out. Nothing else: the Go API independently refuses its tokens
 * (no `mfa` claim while enrolment is pending), so this confinement is a second
 * layer, not the only one.
 */

export const ENROL_PAGE = "/dashboard/account/security";

const ENROL_ONLY_API = new Set(["/api/auth/mfa", "/api/auth/me", "/api/auth/logout"]);

// A newly invited admin can owe both steps. Rotate first, then sign in
// again for enrolment. Only the Go identity path invalidates the session
// on rotation instead of issuing a replacement without the enrolment flag.
export function enrolOnlyMayCallApi(pathname: string, mustRotateFirst = false): boolean {
  if (mustRotateFirst) {
    return pathname === "/api/auth/reset-password" || pathname === "/api/auth/me" || pathname === "/api/auth/logout";
  }
  return ENROL_ONLY_API.has(pathname);
}

export function enrolOnlyMayViewPage(pathname: string): boolean {
  return pathname === ENROL_PAGE || pathname === `${ENROL_PAGE}/`;
}

/**
 * A session (or refresh token) issued at `issuedAt` is void when the user's
 * last MFA reset (`validAfterUnix`, seconds, 0 = never) is later. Mirrors the
 * Go API's check, which is rounded up to whole seconds the same way.
 */
export function sessionVoidedByReset(issuedAt: number, validAfterUnix: number): boolean {
  return validAfterUnix > 0 && issuedAt < validAfterUnix;
}
