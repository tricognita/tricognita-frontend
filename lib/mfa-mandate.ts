/**
 * Only the Postgres identity path announces the organisation's MFA mandate at sign-in. With the legacy store every
 * member without an authenticator would be refused by the API and never led to set one up, so switching the mandate
 * on is refused there. Switching it off stays possible. Every route that writes require_mfa must ask this.
 */
export function mfaMandateRefusal(requireMfa: boolean): { error: string; message: string } | null {
  if (!requireMfa || process.env.IDENTITY_SOURCE === "postgres") return null;
  return {
    error: "mfa_mandate_unavailable",
    message: "This environment cannot require MFA from every member yet. Members can still turn it on for themselves under Account security.",
  };
}
