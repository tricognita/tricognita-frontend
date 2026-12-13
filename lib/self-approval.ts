/**
 * AUD-26: the server refuses self-approval (two-person rule, api/customer_remediation_api.go and
 * api/remediation/store.go ErrSelfApproval). The UI used to offer an enabled Approve button to the proposer anyway.
 * This only decides what is shown; the server still decides what is allowed.
 */
export const SELF_APPROVAL_REASON = "A second person must approve a change you proposed.";

export function isOwnRequest(requestedBy: string | null | undefined, viewerEmail: string | null | undefined): boolean {
  const a = (requestedBy ?? "").trim().toLowerCase();
  const b = (viewerEmail ?? "").trim().toLowerCase();
  return a !== "" && a === b;
}
