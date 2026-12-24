/**
 * The SCIM administration routes' shared gate: the organisation's own administrator only. The Go API takes the
 * organisation from the token and also requires two-step verification.
 */
import { callUpstream, defaultUpstreamDeps, type UpstreamCall } from "@/lib/bff-upstream";
import { ssoEnabled } from "@/lib/sso";
import { PLATFORM_TENANT } from "@/lib/tenant-assign";

/** Both bodies are one short field. */
const MAX_BODY_BYTES = 4 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function scimUpstream(call: UpstreamCall): Promise<Response> {
  const session = await defaultUpstreamDeps.getSession();
  if (session && session.role !== "ADMIN") return Response.json({ error: "organisation_admin_only" }, { status: 403 });
  if (session && session.tenantId === PLATFORM_TENANT) return Response.json({ error: "scim_not_available_for_platform" }, { status: 403 });
  // Accounts are provisioned in the Go-owned identity store: without it nobody could sign in with them.
  if (session && !ssoEnabled()) return Response.json({ error: "scim_not_available" }, { status: 501 });
  return callUpstream(call, { ...defaultUpstreamDeps, getSession: async () => session });
}

/** For `precheck`, which runs only after authentication. */
export const checkId = (id: string) => () => (UUID.test(id) ? null : Response.json({ error: "invalid_id" }, { status: 400 }));

export const checkBody = (body: string) => () =>
  Buffer.byteLength(body) > MAX_BODY_BYTES ? Response.json({ error: "payload_too_large" }, { status: 413 }) : null;
