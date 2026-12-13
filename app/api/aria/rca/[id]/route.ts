export const dynamic = "force-dynamic";
import { cookies } from "next/headers";
import { verifySession, sessionCookieName } from "@/lib/auth";
import { secretOrError, GO_API } from "@/lib/jit-secret";
import { getJitToken, isJitSessionUnavailable } from "@/lib/jit-token";
import { invalidPathParam, upstreamSegment } from "@/lib/upstream-path";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
): Promise<Response> {
  const jar = await cookies();
  const sessionToken = jar.get(sessionCookieName())?.value;
  const session = await verifySession(sessionToken);

  const check = secretOrError();
  if (check instanceof Response) return check;
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });
  const { id } = await params;
  const seg = upstreamSegment(id);
  if (seg === null) return invalidPathParam();
  let token: string;
  try {
    token = await getJitToken({ sub: session.email, tenantId: session.tenantId, role: session.role, sat: session.sat, jti: session.jti, mfa: session.mfa === true });
  } catch (e) {
    // Same mapping as lib/bff-upstream.ts: the session could not be vouched for (503, retryable), never a 500.
    if (isJitSessionUnavailable(e)) return Response.json({ error: "session_check_unavailable" }, { status: 503, headers: { "Retry-After": "5" } });
    throw e;
  }
  try {
    const res = await fetch(`${GO_API}/api/aria/rca/${seg}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    return Response.json(await res.json(), { status: res.status });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return Response.json({ error: `Go API unreachable: ${msg}` }, { status: 502 });
  }
}
