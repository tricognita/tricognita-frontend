/**
 * Server side of the access review routes: an administrator only. The Go API takes the organisation from the token and also
 * requires two-step verification.
 */
import { callUpstream, defaultUpstreamDeps, notImplemented, type UpstreamCall } from "@/lib/bff-upstream";
import { ssoEnabled as usesIdentityStore } from "@/lib/sso";
import { invalidPathParam } from "@/lib/upstream-path";

const MAX_BODY_BYTES = 1024;
// A review lists every active user, so opening or reading one can take longer than an ordinary call.
const TIMEOUT_MS = 30_000;

export async function accessReviewUpstream(call: UpstreamCall): Promise<Response> {
  const session = await defaultUpstreamDeps.getSession();
  if (session && session.role !== "ADMIN") return Response.json({ error: "organisation_admin_only" }, { status: 403 });
  // The review reads the users that sign in; without that identity store it would list the wrong people.
  if (session && !usesIdentityStore()) return notImplemented("Access review");
  if (call.body !== undefined && call.body.length > MAX_BODY_BYTES) return Response.json({ error: "payload_too_large" }, { status: 413 });
  return callUpstream({ timeoutMs: TIMEOUT_MS, ...call }, { ...defaultUpstreamDeps, getSession: async () => session });
}

const REVIEW = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const USER_ID = /^(?!\.{1,2}$)[A-Za-z0-9_.-]{1,64}$/;

/** Stops anything but a review id (and a user id) from being placed in the upstream path. */
export const checkIds = (reviewId: string, userId?: string) => () =>
  REVIEW.test(reviewId) && (userId === undefined || USER_ID.test(userId)) ? null : invalidPathParam();
