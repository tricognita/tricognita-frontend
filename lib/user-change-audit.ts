/**
 * lib/user-change-audit: classifies a user-administration change as PRIVILEGED (grants authority; audit record must
 * be saved BEFORE the change, otherwise 503 and nothing changes) or AUTHORITY-REDUCING (never blocked by an audit
 * outage; recorded best-effort). Pure on purpose: unit-tested directly.
 */
import { ROLES_BY_CAPABILITY } from "./rbac-roster";

export interface UserChange {
  role?: string;
  plan?: string;
  modules?: string[];
  status?: string;
}

export interface UserCurrent {
  role: string;
  status: string;
}

export interface UserChangeAudit {
  type: string;
  privileged: boolean;
  metadata: Record<string, unknown>;
}

/** Higher number = more authority. Unknown roles are not ranked, so changing to or from them is privileged. */
const ROLE_RANK: Record<string, number> = {
  ADMIN: 100,
  SECOPS: 60,
  SOC_LEAD: 60,
  DEVSECOPS: 50,
  CLOUD_ENGINEER: 50,
  RED_TEAMER: 50,
  AUDITOR: 30,
  FINOPS_ANALYST: 30,
  VIEWER: 20,
  CLIENT: 10,
  DESIGNER: 10,
};

/** True only for a move to a strictly lower-ranked role that gains no capability. Any other move counts as privileged. */
export function isRoleDemotion(from: string, to: string): boolean {
  const a = ROLE_RANK[from];
  const b = ROLE_RANK[to];
  const gains = Object.values(ROLES_BY_CAPABILITY).some((r) => (r as string[]).includes(to) && !(r as string[]).includes(from));
  return a !== undefined && b !== undefined && b < a && !gains;
}

/** The audit events a change requires, in the order role, plan, modules, status. */
export function userChangeAudits(id: string, change: UserChange, current: UserCurrent): UserChangeAudit[] {
  const out: UserChangeAudit[] = [];
  if (change.role !== undefined) {
    out.push({
      type: "role.changed",
      privileged: !isRoleDemotion(current.role, change.role),
      metadata: { target_id: id, role: change.role, previous_role: current.role },
    });
  }
  if (change.plan !== undefined) {
    out.push({ type: "user.plan_changed", privileged: true, metadata: { target_id: id, plan: change.plan } });
  }
  if (change.modules !== undefined) {
    out.push({ type: "user.modules_changed", privileged: true, metadata: { target_id: id, modules: change.modules } });
  }
  if (change.status !== undefined) {
    // A closed account moving to "active" or "invite" can be used again; deactivating or suspending reduces access.
    out.push({
      type: "user.status_changed",
      privileged: current.status !== "active" && change.status !== current.status && (change.status === "active" || change.status === "invite"),
      metadata: { target_id: id, status: change.status, previous_status: current.status },
    });
  }
  return out;
}

/** "privileged" if any part of the change grants authority, otherwise "reducing" (or "none" for an empty change). */
export function classifyUserChange(change: UserChange, current: UserCurrent): "privileged" | "reducing" | "none" {
  const audits = userChangeAudits("", change, current);
  if (audits.length === 0) return "none";
  return audits.some((a) => a.privileged) ? "privileged" : "reducing";
}
