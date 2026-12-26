import { cookies } from "next/headers";
import { verifySession, sessionCookieName } from "@/lib/auth";
import { findById, adminResetPassword, sanitize } from "@/lib/users";
import { requireServerAuditEvent } from "@/lib/server-audit";
import { canSeeTenant } from "@/lib/tenant-assign";
import { withRefusals } from "@/lib/identity-refusal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PW_MIN = 12;

async function handlePost(req: Request): Promise<Response> {
  // Only ADMINs may force-reset another user's password
  const jar = await cookies();
  const session = await verifySession(jar.get(sessionCookieName())?.value);
  if (!session) return Response.json({ error: "unauthenticated" }, { status: 401 });
  if (session.role !== "ADMIN") return Response.json({ error: "forbidden" }, { status: 403 });

  let body: { userId?: string; tempPassword?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid_body" }, { status: 400 });
  }

  const { userId, tempPassword } = body;
  if (!userId || typeof userId !== "string") {
    return Response.json({ error: "missing_user_id" }, { status: 400 });
  }
  if (!tempPassword || typeof tempPassword !== "string" || tempPassword.length < PW_MIN) {
    return Response.json(
      { error: "password_too_short", message: `Temporary password must be ≥ ${PW_MIN} characters` },
      { status: 400 }
    );
  }

  // Prevent admin from resetting their own password via this endpoint
  // (they should use the change-password flow instead)
  const target = await findById(userId);
  // Tenant boundary: an admin can only reset passwords of users in their own tenant
  // (platform admins: all). Other tenants' users are reported as not_found.
  if (!target || !canSeeTenant(session.tenantId, target.tenantId)) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  const deactivated = () => Response.json({ error: "account_deactivated", message: "Reactivate the account before resetting its password." }, { status: 409 });
  if (target.status === "deactivated") return deactivated();

  // Privileged: the audit record is saved BEFORE the password changes; without it nothing changes (503).
  const refused = await requireServerAuditEvent({ email: session.email, tenantId: session.tenantId, role: session.role }, "user.password_reset", { target_id: userId });
  if (refused) return refused;
  let updated;
  try {
    updated = await adminResetPassword(userId, tempPassword);
  } catch (err) {
    const code = err instanceof Error ? err.message : "";
    if (code === "account_deactivated") return deactivated();
    if (code === "sso_required") {
      return Response.json({ error: "sso_required", message: "This organisation signs in with single sign-on only, so passwords cannot be reset." }, { status: 409 });
    }
    throw err;
  }
  if (!updated) return Response.json({ error: "not_found" }, { status: 404 });

  return Response.json({
    user: sanitize(updated),
    mustReset: true,
    message: "Password reset. User must change it on next login.",
  });
}

export const POST = withRefusals(handlePost);
