import { canDo } from "@/lib/rbac";
import type { Role } from "@/lib/auth";
import type { RemediationEvidenceEventDTO } from "./dto/remediation-governance";

/**
 * GET /api/remediation/{id}/evidence through the BFF (D-11): who asked for, approved, ran and verified one fix.
 * The Go API decides again, by role, and answers 404 for another tenant's id.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type EvidencePlan = { ok: true; path: string } | { ok: false; status: number; error: string };

export function planRemediationEvidence(role: string | null | undefined, id: string): EvidencePlan {
  if (!canDo(role as Role, "viewRemediationEvidence")) return { ok: false, status: 403, error: "forbidden" };
  if (!UUID.test(id)) return { ok: false, status: 404, error: "not_found" };
  return { ok: true, path: `/api/remediation/${id}/evidence` };
}

const FIELDS = ["auditId", "seq", "action", "actor", "at", "hash", "mode", "outcome", "verificationStatus", "verificationRunId"] as const;

const events = (b: unknown): unknown => (b && typeof b === "object" ? (b as Record<string, unknown>).events : undefined);

export const validateRemediationEvidence = (b: unknown): string | null => (Array.isArray(events(b)) ? null : "missing events list");

/** Only the named fields reach the browser, so a field added to the API later stays private until it is listed here. */
export function shapeRemediationEvidence(b: unknown, id: string): { requestId: string; events: RemediationEvidenceEventDTO[] } {
  const list = events(b) as Array<Record<string, unknown>>;
  return {
    requestId: id,
    events: list.map((e) => Object.fromEntries(FIELDS.filter((k) => e[k] !== undefined).map((k) => [k, e[k]])) as unknown as RemediationEvidenceEventDTO),
  };
}
