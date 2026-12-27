/**
 * lib/user-change-audit: which audit records a user-administration change needs, and which of them must be saved BEFORE
 * the change (otherwise 503 and nothing changes).
 *
 * The decision depends only on the request, never on the user's current role or status: those can change between
 * reading them and writing the new value, and a demotion judged against a stale role could then be an unrecorded
 * promotion. So every change needs its record, except deactivation, which can only take access away and must work
 * during an audit outage. The Go identity store applies the same rule (identityUpdate). Pure on purpose: unit-tested.
 */
export interface UserChange {
  role?: string;
  plan?: string;
  modules?: string[];
  status?: string;
}

/** As read just before the change; only recorded, never used to decide. */
export interface UserCurrent {
  role: string;
  status: string;
}

export interface UserChangeAudit {
  type: string;
  privileged: boolean;
  metadata: Record<string, unknown>;
}

/** The audit events a change requires, in the order role, plan, modules, status. */
export function userChangeAudits(id: string, change: UserChange, current: UserCurrent): UserChangeAudit[] {
  const out: UserChangeAudit[] = [];
  if (change.role !== undefined) {
    out.push({
      type: "role.changed",
      privileged: true,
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
    out.push({
      type: "user.status_changed",
      privileged: change.status !== "deactivated",
      metadata: { target_id: id, status: change.status, previous_status: current.status },
    });
  }
  return out;
}
