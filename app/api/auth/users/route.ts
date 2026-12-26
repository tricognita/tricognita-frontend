import { validateModules, defaultModulesFor } from "@/lib/modules";
import { deliverInvitation } from "@/lib/invitation";
import { sendPlainEmail } from "@/lib/notify";
import { cookies } from "next/headers";
import { verifySession, sessionCookieName, ROLES, type Role } from "@/lib/auth";
import { listUsers, inviteUser, sanitize, type UserPlan } from "@/lib/users";
import { recordServerAuditEvent, requireServerAuditEvent } from "@/lib/server-audit";
import { resolveInviteTenant, canSeeTenant } from "@/lib/tenant-assign";
import { isPlausibleEmail } from "@/lib/email-format";
import { REFUSAL_MESSAGES, withRefusals } from "@/lib/identity-refusal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PLANS: UserPlan[] = ["free", "starter", "professional", "enterprise"];

type AdminSession = NonNullable<Awaited<ReturnType<typeof verifySession>>>;

async function requireAdmin(): Promise<AdminSession | Response> {
  const jar = await cookies();
  const session = await verifySession(jar.get(sessionCookieName())?.value);
  if (!session) return Response.json({ error: "unauthenticated" }, { status: 401 });
  if (session.role !== "ADMIN") return Response.json({ error: "forbidden" }, { status: 403 });
  return session;
}

async function handleGet(): Promise<Response> {
  const gate = await requireAdmin();
  if (gate instanceof Response) return gate;
  // Platform admins see everyone; a customer's admin only sees their own tenant.
  const users = (await listUsers()).filter((u) => canSeeTenant(gate.tenantId, u.tenantId));
  return Response.json({ users: users.map(sanitize) });
}

async function handlePost(req: Request): Promise<Response> {
  const gate = await requireAdmin();
  if (gate instanceof Response) return gate;
  const session = gate;

  let body: {
    email?: string;
    name?: string;
    role?: string;
    plan?: string;
    modules?: string[];
    password?: string;
    tenantId?: string;
  };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid_body" }, { status: 400 });
  }

  const email = (body.email ?? "").trim().toLowerCase();
  const name = (body.name ?? "").trim();
  const role = body.role as Role | undefined;
  const plan = (body.plan as UserPlan | undefined) ?? "free";
  const modules = body.modules;

  if (!isPlausibleEmail(email)) return Response.json({ error: "invalid_email" }, { status: 400 });
  if (name.length < 2) return Response.json({ error: "invalid_name" }, { status: 400 });
  if (!role || !ROLES.includes(role)) return Response.json({ error: "invalid_role" }, { status: 400 });
  if (!PLANS.includes(plan)) return Response.json({ error: "invalid_plan" }, { status: 400 });
  if (modules !== undefined && validateModules(modules) !== null) {
    return Response.json({ error: "invalid_modules" }, { status: 400 });
  }

  const tenant = resolveInviteTenant(session.tenantId, body.tenantId);
  if (!tenant.ok) {
    return Response.json({ error: tenant.error }, { status: tenant.error === "invalid_tenant" ? 400 : 403 });
  }

  // Privileged: the audit record is saved BEFORE the invitation exists; without it nothing is created (503).
  const refused = await requireServerAuditEvent(session, "user.invited", { invited: email, role, tenant: tenant.tenantId });
  if (refused) return refused;
  try {
    const user = await inviteUser({ email, name, role, plan, modules: modules ?? defaultModulesFor(role), tenantId: tenant.tenantId });
    const setupToken = "setupToken" in user && typeof (user as { setupToken?: unknown }).setupToken === "string"
      ? (user as { setupToken: string }).setupToken
      : undefined;
    // The account exists from here on. Delivery has its own explicit state and never fails the request.
    const invitation = await deliverInvitation(
      { name, email, role, invitedBy: session.email || "an administrator", ...(setupToken ? { setupToken } : {}) },
      { env: process.env, send: sendPlainEmail },
    );
    // The outcome of the delivery, best-effort: the invitation itself was recorded above, before it existed.
    await recordServerAuditEvent(session, "user.invited", {
      invited: email, role, tenant: tenant.tenantId, delivery: invitation.status, delivery_reason: invitation.reason ?? null,
    });
    return Response.json({ user: sanitize(user), invitation }, { status: 201 });
  } catch (err) {
    // Only a short snake_case code (email_exists, API error codes) is meant for the client; any other message (driver, network,
    // runtime) can carry internals and is replaced by a fixed label.
    const raw = err instanceof Error ? err.message : "";
    if (Object.hasOwn(REFUSAL_MESSAGES, raw)) throw err; // answered by withRefusals
    const msg = /^[a-z][a-z0-9_]{1,40}$/.test(raw) ? raw : "invite_failed";
    const status = msg === "email_exists" ? 409 : 500;
    return Response.json({ error: msg }, { status });
  }
}

// Suspended organisation or full plan: a clear 403 (lib/identity-refusal.ts).
export const GET = withRefusals(handleGet);
export const POST = withRefusals(handlePost);
