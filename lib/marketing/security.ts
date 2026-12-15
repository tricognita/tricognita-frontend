/**
 * Public security and trust claims for /security.
 *
 * Every claim cites the row of the product truth register it comes from
 * (docs/02_Company/Marketing/MARKETING_CLAIMS_GUARDRAILS.md §2) and uses that
 * row's approved wording, or its interim wording where the row is gated. A
 * claim may only cite a row marked AVAILABLE, AVAILABLE — WORDING, or GATED
 * with interim wording; lib/marketing-capabilities.test.ts checks this.
 *
 * Deliberately NOT claimed here, and why (register rows in brackets):
 * - that Tricognita cannot read your data: AWS read-only access can read
 *   some stored data [C8];
 * - two-person approval [R4]; tamper-evident records [E4];
 *   independent verification [E6]; published hosting locations [S4];
 *   data residency [S5]; certifications [S6, stated as not held];
 *   credential encryption at rest [S7];
 * - the external-ID and "only Tricognita can assume" access wording [C5]:
 *   the external ID is optional in the current onboarding.
 */

export interface SecurityClaim {
  text: string;
  /** Register row in MARKETING_CLAIMS_GUARDRAILS.md §2 (e.g. "C7"). */
  source: string;
}

/** Scope the beta to Reader access and customer-operated changes.
 * Approval and verification are instructions for the customer. Do not
 * promise automatic execution, separation enforcement or scheduled checks.
 */
export const CUSTOMER_CONTROL: SecurityClaim[] = [
  { text: "For AWS assessments, grant read-only access scoped to the account you want to check; for Azure assessments when enabled, grant Reader access on the subscription. Some checks may remain unavailable with read-only permissions.", source: "C7" },
  { text: "Keep write access with your engineers. Your team applies changes in the beta.", source: "R2" },
];

export const REMEDIATION_RULES: SecurityClaim[] = [
  { text: "Have an authorised reviewer approve each proposed change before your team applies it.", source: "R2" },
  { text: "Use the audit log to review recorded proposals and approvals.", source: "E7" },
  { text: "After your team applies a fix, request another assessment and compare the result for the same resource.", source: "R5" },
];

/** How checks, evidence and the record of actions work. */
export const EVIDENCE_CLAIMS: SecurityClaim[] = [
  { text: "Each control is checked by a defined rule. AI does not decide whether a control passes.", source: "A4" },
  { text: "If a control cannot be checked, we say so. It is never counted as passing.", source: "A5" },
  { text: "Evidence records identify the control, resource, time and result.", source: "E1" },
  { text: "Each evidence record is signed and linked to the one before it.", source: "E2" },
  { text: "When a record is opened, the product checks it still matches what was written.", source: "E3" },
  // E6 forbids "independently verifiable"; this is its approved wording.
  { text: "Tricognita verifies each record's integrity.", source: "E6" },
  { text: "The audit log links recorded actions. Keep a separate record of changes made outside Tricognita.", source: "E7" },
];

/** How the platform itself controls access. */
export const PLATFORM_CLAIMS: SecurityClaim[] = [
  {
    text: "Give each person the access they need: administrators, security operators, and read-only auditors.",
    source: "S1",
  },
  {
    text: "Invite your auditor with a read-only role. They can review controls and evidence.",
    source: "S2",
  },
  { text: "Each organisation's data is kept separate.", source: "S3" },
];

/** Stated plainly, because customers ask (register S6, approved wording). */
export const CERTIFICATION_STATEMENT = "Tricognita does not yet hold a SOC 2 or ISO 27001 certification.";

/** What is deliberately not claimed today, in customer terms. */
export const NOT_CLAIMED: string[] = [
  "That read-only access cannot read any of your data: Reader access reads resource configuration, and we will walk you through exactly what is read.",
  "Automated fixes: the platform does not change your cloud today.",
  "Scheduled re-checks: you re-run a check on demand today.",
  "Hosted Azure assessment execution (currently paused pending credential validation) or Google Cloud support in the software.",
  "Single sign-on, management of several accounts in one view, PDF reports, an exceptions workflow or scheduled alerts.",
  "Published hosting locations, or data residency in a particular country.",
  "Company certifications, audit reports or penetration test reports.",
  "Any commitment on service availability.",
  "Encryption commitments beyond what is documented for each engagement.",
];

/** How a change moves from finding to verified result. */
export const CHANGE_FLOW = [
  { step: "Find", body: "A defined check shows a control failing on a resource, with the value observed and the value expected." },
  { step: "Propose", body: "A change is proposed: what changes, on which resource, and how to roll it back." },
  { step: "Approve", body: "An authorised reviewer approves it." },
  { step: "Apply", body: "Your engineers make the change. The platform does not." },
  { step: "Verify", body: "The same check is run again, and the result is recorded." },
];
