/**
 * Wire shapes for remediation governance (ADR-003). They mirror the Go structs in
 * api/remediation/governance_store.go; remediation-governance.test.ts compares the field names with that source.
 */

export type RemediationMode = "MANUAL" | "APPROVAL_BASED" | "AUTONOMOUS";

export interface MaintenanceWindowDTO {
  tz: string;
  days: number[];
  /** minutes after midnight in tz */
  start: number;
  end: number;
}

export interface RemediationPolicyDTO {
  policyId: string;
  version: number;
  level: string;
  accountId: string;
  environment: string;
  resourceGroup: string;
  action: string;
  mode: string;
  approvals: number;
  /** null when the policy has no window restriction */
  windows: MaintenanceWindowDTO[] | null;
  expiresAt?: string;
  disabled: boolean;
  /** absent: the 30 minute default applies */
  approvalTtlMinutes?: number;
  createdBy?: string;
  createdAt?: string;
}

/** accountId "" is the switch for the whole organisation. */
export interface KillSwitchDTO {
  accountId: string;
  engaged: boolean;
  actor: string;
  reason: string;
  updatedAt: string;
}

export interface RemediationEvidenceEventDTO {
  auditId: number;
  seq: number;
  action: string;
  actor: string;
  at: string;
  hash: string;
  mode?: string;
  outcome?: string;
  verificationStatus?: string;
  verificationRunId?: string;
}
