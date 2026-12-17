import { cookies } from "next/headers";
import { verifySession, sessionCookieName } from "@/lib/auth";
import { secretOrError, GO_API } from "@/lib/jit-secret";
import { getJitToken, isJitSessionUnavailable } from "@/lib/jit-token";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_GET_SLUGS = new Set([
  "graph",
  "attack-paths",
  "ciem",
  "cwpp",
  "kspm",
  "dspm",
  "vulnerabilities",
  "threats",
  "cdr",
  "cnapp/summary",
]);

const ALLOWED_POST_SLUGS = new Set(["cdr/events"]);

async function proxyCloudRequest(
  req: Request,
  context: { params: Promise<{ slug: string[] }> },
  method: "GET" | "POST",
): Promise<Response> {
  const { slug } = await context.params;
  const joined = (slug || []).join("/");
  const allowed = method === "GET" ? ALLOWED_GET_SLUGS.has(joined) : ALLOWED_POST_SLUGS.has(joined);
  if (!allowed) {
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  const jar = await cookies();
  const sessionToken = jar.get(sessionCookieName())?.value;
  const session = await verifySession(sessionToken);
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });

  const check = secretOrError();
  if (check instanceof Response) return check;
  let token: string;
  try {
    token = await getJitToken({
      sub: session.email,
      tenantId: session.tenantId,
      role: session.role,
      sat: session.sat,
      jti: session.jti,
      mfa: session.mfa === true,
    });
  } catch (e) {
    if (isJitSessionUnavailable(e)) {
      return Response.json({ error: "session_check_unavailable" }, { status: 503, headers: { "Retry-After": "5" } });
    }
    throw e;
  }

  const url = new URL(req.url);
  const qs = url.searchParams.toString();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "X-Initiated-By": session.email,
  };
  let body: string | undefined;
  if (method === "POST") {
    headers["Content-Type"] = "application/json";
    body = await req.text();
  }

  try {
    const upstream = await fetch(`${GO_API}/api/cloud/${joined}${qs ? "?" + qs : ""}`, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(15000),
    });
    const text = await upstream.text();
    return new Response(text, {
      status: upstream.status,
      headers: { "Content-Type": upstream.headers.get("Content-Type") || "application/json" },
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return Response.json({ error: "backend_unreachable", detail }, { status: 502 });
  }
}

export async function GET(req: Request, context: { params: Promise<{ slug: string[] }> }): Promise<Response> {
  return proxyCloudRequest(req, context, "GET");
}

export async function POST(req: Request, context: { params: Promise<{ slug: string[] }> }): Promise<Response> {
  return proxyCloudRequest(req, context, "POST");
}
