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

/*
 * Sources "V1".."V5" are not claims-register rows. They record behaviour
 * observed on staging on 2026-12-06 (Azure, one real subscription, Reader
 * service principal). Add matching rows to MARKETING_CLAIMS_GUARDRAILS.md
 * before the register trace in marketing-security.test.ts is run in the
 * monorepo.
 */

/** What stays under the customer's control. */
export const CUSTOMER_CONTROL: SecurityClaim[] = [
  { text: "Checking your controls needs read-only access: a Reader service principal on Azure.", source: "C7" },
  { text: "The platform is not given write access to your cloud and does not change it. Your engineers apply changes.", source: "V1" },
  { text: "A proposed change needs approval from a named person other than the person who proposed it.", source: "V2" },
];

/** How a change is proposed, approved and checked. */
export const REMEDIATION_RULES: SecurityClaim[] = [
  { text: "A proposed change needs approval from a named person other than the person who proposed it.", source: "V2" },
  { text: "Your team applies the approved change. The platform records the proposal, the approval and who made them.", source: "V1" },
  { text: "After your team applies a fix, the same check can be run again to see whether it passes.", source: "V3" },
];

/** How checks, evidence and the record of actions work. */
export const EVIDENCE_CLAIMS: SecurityClaim[] = [
  { text: "Each control is checked by a defined rule. AI does not decide whether a control passes.", source: "A4" },
  { text: "If a control cannot be checked, we say so. It is never counted as passing.", source: "A5" },
  { text: "Every check is saved as an evidence record: the control, the resources, the time and the result.", source: "E1" },
  { text: "Each evidence record is signed and linked to the one before it.", source: "E2" },
  { text: "When a record is opened, the product checks it still matches what was written.", source: "E3" },
  // E6 forbids "independently verifiable"; this is its approved wording.
  { text: "Tricognita verifies each record's integrity.", source: "E6" },
  { text: "Every request, approval and change is recorded in a linked audit log.", source: "E7" },
];

/** How the platform itself controls access. */
export const PLATFORM_CLAIMS: SecurityClaim[] = [
  {
    text: "Give each person the access they need: administrators, security operators, and read-only auditors.",
    source: "S1",
  },
  {
    text: "Invite your auditor with a read-only role. They can see controls and evidence, and cannot change anything.",
    source: "S2",
  },
  { text: "Each organisation's data is kept separate.", source: "S3" },
  { text: "Administrators must sign in with multi-factor authentication.", source: "V4" },
];

/** Stated plainly, because customers ask (register S6, approved wording). */
export const CERTIFICATION_STATEMENT = "Tricognita does not yet hold a SOC 2 or ISO 27001 certification.";

/** What is deliberately not claimed today, in customer terms. */
export const NOT_CLAIMED: string[] = [
  "That read-only access cannot read any of your data: Reader access reads resource configuration, and we will walk you through exactly what is read.",
  "Automated fixes: the platform does not change your cloud today.",
  "Scheduled re-checks: you re-run a check on demand today.",
  "Support for AWS or Google Cloud in the software.",
  "Single sign-on, management of several subscriptions in one view, PDF reports, an exceptions workflow or scheduled alerts.",
  "Published hosting locations, or data residency in a particular country.",
  "Company certifications, audit reports or penetration test reports.",
  "Any commitment on service availability.",
  "Encryption commitments beyond what is documented for each engagement.",
];

/** How a change moves from finding to verified result. */
export const CHANGE_FLOW = [
  { step: "Find", body: "A defined check shows a control failing on a resource, with the value observed and the value expected." },
  { step: "Propose", body: "A change is proposed: what changes, on which resource, and how to roll it back." },
  { step: "Approve", body: "A named person other than the proposer approves it." },
  { step: "Apply", body: "Your engineers make the change. The platform does not." },
  { step: "Verify", body: "The same check is run again, and the result is recorded." },
];
