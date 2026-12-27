import { validateModules } from "@/lib/modules";
import { cookies } from "next/headers";
import { verifySession, sessionCookieName, ROLES, type Role } from "@/lib/auth";
import { canSeeTenant } from "@/lib/tenant-assign";
import { recordServerAuditEvent, auditUserChange } from "@/lib/server-audit";
import { userChangeAudits, type UserChange } from "@/lib/user-change-audit";
import { withRefusals } from "@/lib/identity-refusal";
import {
  updateRole, setStatus, sanitize, findByEmail, findById,
  updateModules, updatePlan, deleteUser,
  type UserPlan,
} from "@/lib/users";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PLANS: UserPlan[] = ["free", "starter", "professional", "enterprise"];

async function requireAdmin(): Promise<
  { ok: true; selfEmail: string; selfId: string; tenantId: string } | Response
> {
  const jar = await cookies();
  const session = await verifySession(jar.get(sessionCookieName())?.value);
  if (!session) return Response.json({ error: "unauthenticated" }, { status: 401 });
  if (session.role !== "ADMIN") return Response.json({ error: "forbidden" }, { status: 403 });
  const self = await findByEmail(session.email);
  return { ok: true, selfEmail: session.email, selfId: self?.id ?? "", tenantId: session.tenantId };
}

// An admin may only manage users in their own tenant (platform admins: all).
// A user in another tenant is reported as not_found so its existence is not revealed.
async function scopedTarget(gate: { tenantId: string }, id: string): Promise<Response | null> {
  const target = await findById(id);
  if (!target || !canSeeTenant(gate.tenantId, target.tenantId)) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }
  return null;
}

// Audit step for a change to one user: every change is gated (503, nothing changed) except deactivation, which is
// recorded best-effort. See lib/user-change-audit.ts.
async function auditChange(
  gate: { selfEmail: string; tenantId: string },
  id: string,
  change: UserChange,
): Promise<Response | null> {
  const target = await findById(id);
  if (!target) return Response.json({ error: "not_found" }, { status: 404 });
  return auditUserChange(
    { email: gate.selfEmail, tenantId: gate.tenantId, role: "ADMIN" },
    userChangeAudits(id, change, { role: target.role, status: target.status }),
  );
}

function lastAdminResponse(): Response {
  return Response.json(
    { error: "last_admin", message: "Cannot downgrade last admin" },
    { status: 403 }
  );
}

// A body must be a JSON object that names only fields this endpoint changes. An unknown field (for example
// {active:false}, which looks like a suspension) used to be ignored with a 200, so an administrator could believe an
// account was suspended when nothing had changed. Refuse it instead.
const UPDATABLE_FIELDS = ["role", "plan", "modules", "status"] as const;
function rejectUnsupportedFields(body: unknown): Response | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ error: "invalid_body" }, { status: 400 });
  }
  const keys = Object.keys(body as Record<string, unknown>);
  const unknown = keys.filter((k) => !(UPDATABLE_FIELDS as readonly string[]).includes(k));
  if (unknown.length > 0) {
    return Response.json({ error: "unsupported_field", fields: unknown.slice(0, 10), allowed: [...UPDATABLE_FIELDS] }, { status: 400 });
  }
  if (keys.every((k) => (body as Record<string, unknown>)[k] === undefined)) {
    return Response.json({ error: "nothing_to_update" }, { status: 400 });
  }
  return null;
}

// ── PUT (existing — role / status / modules) ──────────────────────────────────

async function handlePut(
  req: Request,
  ctx: { params: Promise<{ id: string }> }
): Promise<Response> {
  const gate = await requireAdmin();
  if (gate instanceof Response) return gate;
  const { id } = await ctx.params;
  const denied = await scopedTarget(gate, id);
  if (denied) return denied;

  let body: { role?: string; status?: string; modules?: string[]; plan?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid_body" }, { status: 400 });
  }
  const refused = rejectUnsupportedFields(body);
  if (refused) return refused;

  const self = await findByEmail(gate.selfEmail);

  if (body.role !== undefined) {
    const role = body.role as Role;
    if (!ROLES.includes(role)) return Response.json({ error: "invalid_role" }, { status: 400 });
    if (self && self.id === id && self.role === "ADMIN" && role !== "ADMIN") {
      return lastAdminResponse();
    }
    // The record is saved BEFORE the change, else 503.
    const refused = await auditChange(gate, id, { role });
    if (refused) return refused;
    try {
      const updated = await updateRole(id, role);
      if (!updated) return Response.json({ error: "not_found" }, { status: 404 });
      return Response.json({ user: sanitize(updated) });
    } catch (err) {
      if (err instanceof Error && err.message === "last_admin") return lastAdminResponse();
      throw err;
    }
  }

  if (body.status !== undefined) {
    const status = body.status;
    if (status !== "active" && status !== "deactivated") {
      return Response.json({ error: "invalid_status" }, { status: 400 });
    }
    if (self && self.id === id && status === "deactivated") {
      return Response.json({ error: "cannot_deactivate_self" }, { status: 400 });
    }
    // Activation is gated; deactivation is recorded best-effort.
    const refused = await auditChange(gate, id, { status });
    if (refused) return refused;
    try {
      const updated = await setStatus(id, status);
      if (!updated) return Response.json({ error: "not_found" }, { status: 404 });
      return Response.json({ user: sanitize(updated) });
    } catch (err) {
      if (err instanceof Error && err.message === "last_admin") return lastAdminResponse();
      throw err;
    }
  }

  if (body.modules !== undefined) {
    if (validateModules(body.modules) !== null) {
      return Response.json({ error: "invalid_modules" }, { status: 400 });
    }
    const refused = await auditChange(gate, id, { modules: body.modules });
    if (refused) return refused;
    const updated = await updateModules(id, body.modules);
    if (!updated) return Response.json({ error: "not_found" }, { status: 404 });
    return Response.json({ user: sanitize(updated) });
  }

  if (body.plan !== undefined) {
    if (!PLANS.includes(body.plan as UserPlan)) {
      return Response.json({ error: "invalid_plan" }, { status: 400 });
    }
    const refused = await auditChange(gate, id, { plan: body.plan });
    if (refused) return refused;
    const updated = await updatePlan(id, body.plan as UserPlan);
    if (!updated) return Response.json({ error: "not_found" }, { status: 404 });
    return Response.json({ user: sanitize(updated) });
  }

  return Response.json({ error: "nothing_to_update" }, { status: 400 });
}

// ── PATCH (bulk update: role + plan + modules in one call) ────────────────────

async function handlePatch(
  req: Request,
  ctx: { params: Promise<{ id: string }> }
): Promise<Response> {
  const gate = await requireAdmin();
  if (gate instanceof Response) return gate;
  const { id } = await ctx.params;
  const denied = await scopedTarget(gate, id);
  if (denied) return denied;

  let body: { role?: string; plan?: string; modules?: string[]; status?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid_body" }, { status: 400 });
  }
  const refused = rejectUnsupportedFields(body);
  if (refused) return refused;

  const target = await findById(id);
  if (!target) return Response.json({ error: "not_found" }, { status: 404 });

  const self = await findByEmail(gate.selfEmail);

  // Validate everything first so nothing is audited or changed for a bad request.
  if (body.role !== undefined) {
    if (!ROLES.includes(body.role as Role)) return Response.json({ error: "invalid_role" }, { status: 400 });
    if (self && self.id === id && self.role === "ADMIN" && body.role !== "ADMIN") return lastAdminResponse();
  }
  if (body.plan !== undefined && !PLANS.includes(body.plan as UserPlan)) {
    return Response.json({ error: "invalid_plan" }, { status: 400 });
  }
  if (body.modules !== undefined && validateModules(body.modules) !== null) {
    return Response.json({ error: "invalid_modules" }, { status: 400 });
  }
  if (body.status !== undefined) {
    if (body.status !== "active" && body.status !== "deactivated" && body.status !== "invite") {
      return Response.json({ error: "invalid_status" }, { status: 400 });
    }
    if (self && self.id === id && body.status === "deactivated") {
      return Response.json({ error: "cannot_deactivate_self" }, { status: 400 });
    }
  }

  // Everything but deactivation is audited BEFORE any change, else 503 and nothing changes.
  const auditRefused = await auditUserChange(
    { email: gate.selfEmail, tenantId: gate.tenantId, role: "ADMIN" },
    userChangeAudits(id, body, { role: target.role, status: target.status }),
  );
  if (auditRefused) return auditRefused;

  // Apply changes sequentially in a safe order: role → plan → modules → status
  try {
    if (body.role !== undefined) await updateRole(id, body.role as Role);
    if (body.plan !== undefined) await updatePlan(id, body.plan as UserPlan);
    if (body.modules !== undefined) await updateModules(id, body.modules);
    if (body.status !== undefined) await setStatus(id, body.status as "active" | "deactivated" | "invite");
  } catch (err) {
    if (err instanceof Error && err.message === "last_admin") return lastAdminResponse();
    const refusal = identityRefusal(err);
    if (refusal) return refusal;
    throw err;
  }

  // Re-fetch final state after all mutations
  const updated = await findById(id);
  if (!updated) return Response.json({ error: "not_found" }, { status: 404 });
  return Response.json({ user: sanitize(updated) });
}

/** A refusal from the identity service that an admin can understand: a clear 4xx, never a 500. Null = not one of those. */
function identityRefusal(err: unknown): Response | null {
  if (!(err instanceof Error)) return null;
  if (err.message === "admin_required") return Response.json({ error: "admin_required" }, { status: 403 });
  if (err.message === "invite_must_set_password" || err.message === "plan_managed_by_contract") {
    return Response.json({ error: err.message }, { status: 409 });
  }
  return null;
}

// ── DELETE ────────────────────────────────────────────────────────────────────

async function handleDelete(
  _req: Request,
  ctx: { params: Promise<{ id: string }> }
): Promise<Response> {
  const gate = await requireAdmin();
  if (gate instanceof Response) return gate;
  const { id } = await ctx.params;
  const denied = await scopedTarget(gate, id);
  if (denied) return denied;

  // Prevent self-deletion
  if (gate.selfId && gate.selfId === id) {
    return Response.json({ error: "cannot_delete_self" }, { status: 400 });
  }

  try {
    const ok = await deleteUser(id);
    if (!ok) return Response.json({ error: "not_found" }, { status: 404 });
    // Removing a user reduces authority: recorded best-effort once it happened, never blocked by an audit outage.
    await recordServerAuditEvent({ email: gate.selfEmail, tenantId: gate.tenantId, role: "ADMIN" }, "user.removed", { target_id: id });
    return Response.json({ deleted: true });
  } catch (err) {
    if (err instanceof Error && err.message === "last_admin") return lastAdminResponse();
    const refusal = identityRefusal(err);
    if (refusal) return refusal;
    throw err;
  }
}

// Suspended organisation or full plan: a clear 403 (lib/identity-refusal.ts).
export const PUT = withRefusals(handlePut);
export const PATCH = withRefusals(handlePatch);
export const DELETE = withRefusals(handleDelete);
