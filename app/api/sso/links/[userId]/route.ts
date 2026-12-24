/**
 * DELETE /api/sso/links/{userId}: forget a user's link to the identity provider. The Go API takes the organisation
 * from the token, requires two-step verification and answers 404 for a user it does not know there.
 */
import { callUpstream, defaultUpstreamDeps } from "@/lib/bff-upstream";
import { ssoEnabled } from "@/lib/sso";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(_req: Request, { params }: { params: Promise<{ userId: string }> }): Promise<Response> {
  const session = await defaultUpstreamDeps.getSession();
  if (session && session.role !== "ADMIN") return Response.json({ error: "organisation_admin_only" }, { status: 403 });
  const { userId } = await params;
  if (session && !/^[A-Za-z0-9_-]{1,64}$/.test(userId)) return Response.json({ error: "invalid_user_id" }, { status: 400 });
  if (session && !ssoEnabled()) return Response.json({ error: "not_found" }, { status: 404 });
  const res = await callUpstream({ method: "DELETE", path: `/api/sso/links/${userId}` }, { ...defaultUpstreamDeps, getSession: async () => session });
  return res.ok ? Response.json({ ok: true }) : res;
}
