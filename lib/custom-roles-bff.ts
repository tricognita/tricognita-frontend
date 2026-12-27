/**
 * Server side of the custom role routes: an administrator only. The Go API takes the organisation from the token, also
 * requires two-step verification, and decides what a role may hold.
 */
import { USER_ID } from "@/lib/access-reviews-bff";
import { callUpstream, defaultUpstreamDeps, notImplemented, type UpstreamCall } from "@/lib/bff-upstream";
import { ssoEnabled as usesIdentityStore } from "@/lib/sso";
import { invalidPathParam } from "@/lib/upstream-path";

const MAX_BODY_BYTES = 1024;

export async function customRoleUpstream(call: UpstreamCall): Promise<Response> {
  const session = await defaultUpstreamDeps.getSession();
  if (session && session.role !== "ADMIN") return Response.json({ error: "organisation_admin_only" }, { status: 403 });
  // A role is held in that identity store; without it nothing would enforce one.
  if (session && !usesIdentityStore()) return notImplemented("Custom roles");
  if (call.body !== undefined && Buffer.byteLength(call.body) > MAX_BODY_BYTES) return Response.json({ error: "payload_too_large" }, { status: 413 });
  return callUpstream(call, { ...defaultUpstreamDeps, getSession: async () => session });
}

/** Stops anything but a user id from being placed in the upstream path. */
export const checkUserId = (userId: string) => () => (USER_ID.test(userId) ? null : invalidPathParam());
