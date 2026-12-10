import { cookies } from "next/headers";
import { verifySession, sessionCookieName } from "@/lib/auth";
import { PLATFORM_TENANT } from "@/lib/tenant-assign";
import { mintSetupToken, isIdentityUnavailable } from "@/lib/users-go";
import { deliverSetupLink } from "@/lib/invitation";
import { sendPlainEmail } from "@/lib/notify";
import { recordServerAuditEvent } from "@/lib/server-audit";
import { isPlausibleEmail } from "@/lib/email-format";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/admin/platform/setup-link  { userId } | { email }
 *
 * First-admin activation. Provisioning creates a customer's first ADMIN as an invitation with no password. A
 * PLATFORM-tenant ADMIN (MFA-verified) calls this to mint a single-use, 72-hour setup token and email the person a
 * link to /setup-password. Calling it again replaces the earlier link. Go re-checks platform-admin and audits the
 * mint; this route audits the send. The token is returned to the caller only if the email could not be sent.
 */
export async function POST(req: Request): Promise<Response> {
  const jar = await cookies();
  const session = await verifySession(jar.get(sessionCookieName())?.value);
  if (!session) return Response.json({ error: "unauthenticated" }, { status: 401 });
  if (session.role !== "ADMIN" || session.tenantId !== PLATFORM_TENANT) return Response.json({ error: "platform_admin_only" }, { status: 403 });
  if (session.mfa !== true) return Response.json({ error: "mfa_required" }, { status: 403 });

  let body: { userId?: unknown; email?: unknown };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "invalid_json" }, { status: 400 });
  }
  const userId = typeof body.userId === "string" ? body.userId.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (!userId && !isPlausibleEmail(email)) return Response.json({ error: "user_required" }, { status: 400 });

  let minted;
  try {
    minted = await mintSetupToken(userId ? { id: userId } : { email });
  } catch (err) {
    if (isIdentityUnavailable(err)) return Response.json({ error: "identity_unavailable" }, { status: 503, headers: { "Retry-After": "5" } });
    throw err;
  }
  if (minted.kind === "not_found") return Response.json({ error: "not_found" }, { status: 404 });
  if (minted.kind === "forbidden") return Response.json({ error: "platform_admin_only" }, { status: 403 });
  if (minted.kind === "not_awaiting_setup") {
    return Response.json({ error: "not_awaiting_setup", message: "This account already has a password or is deactivated." }, { status: 409 });
  }

  const delivery = await deliverSetupLink(
    { name: minted.name || "there", email: minted.email, token: minted.token, sentBy: session.email || "a Tricognita administrator" },
    { env: process.env, send: sendPlainEmail },
  );
  await recordServerAuditEvent(session, "user.setup_link_sent", { target: minted.email, delivery: delivery.status, delivery_reason: delivery.reason ?? null });
  return Response.json(
    { ok: true, email: minted.email, expiresAt: minted.expiresAt, delivery: { status: delivery.status, reason: delivery.reason ?? null }, ...(delivery.setupLink ? { setupLink: delivery.setupLink } : {}) },
    { headers: { "Cache-Control": "no-store" } },
  );
}
