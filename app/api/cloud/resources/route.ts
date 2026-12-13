import { cookies } from "next/headers";
import { verifySession, sessionCookieName } from "@/lib/auth";
import { secretOrError, GO_API } from "@/lib/jit-secret";
import { getJitToken, isJitSessionUnavailable } from "@/lib/jit-token";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const jar = await cookies();
  const sessionToken = jar.get(sessionCookieName())?.value;
  const session = await verifySession(sessionToken);
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });

  const check = secretOrError();
  if (check instanceof Response) return check;
  let token: string;
  try {
    token = await getJitToken({ sub: session.email, tenantId: session.tenantId, role: session.role, sat: session.sat, jti: session.jti, mfa: session.mfa === true });
  } catch (e) {
    // Same mapping as lib/bff-upstream.ts: the session could not be vouched for (503, retryable), never a 500.
    if (isJitSessionUnavailable(e)) return Response.json({ error: "session_check_unavailable" }, { status: 503, headers: { "Retry-After": "5" } });
    throw e;
  }

  const url = new URL(req.url);
  const qs = url.searchParams.toString();
  try {
    const upstream = await fetch(`${GO_API}/api/cloud/resources${qs ? "?" + qs : ""}`, {
      headers: { Authorization: `Bearer ${token}`, "X-Initiated-By": session.email },
      signal: AbortSignal.timeout(10000),
    });
    if (!upstream.ok) return upstream;
    return Response.json(await upstream.json());
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return Response.json({ error: "backend_unreachable", message: "No data available. Connect a cloud environment to begin scanning.", detail }, { status: 502 });
  }
}
