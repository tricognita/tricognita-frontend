import { getRequiredEnv } from "./env";

export type JITTier = "AUTO" | "OPERATOR" | "DUAL_CONTROL" | "CISO";
// issueJITToken was removed (contract F5): it had no callers, minted an untenanted OPERATOR token for a random
// subject, and was a second minter beside lib/jit-token.ts getJitToken, which is now the only one.

export function secretOrError(): { secret: string } | Response {
  try {
    // During build phase, we return a dummy to prevent crashes
    if (process.env.NEXT_PHASE === "phase-production-build") {
      return { secret: "BUILD_TIME_DUMMY_SECRET_DO_NOT_USE" };
    }
    const secret = getRequiredEnv("SENTINEL_JIT_SECRET");
    if (secret.length < 32) {
      throw new Error("Secret too short");
    }
    return { secret };
  } catch (err) {
    return Response.json(
      { error: "jit_not_configured", message: "Security parameters missing or invalid." },
      { status: 503 }
    );
  }
}

import { resolveGoApi } from "./go-api-url";

export const GO_API = resolveGoApi();

// Wraps fetch with a timeout + structured error log so Vercel logs show the
// upstream URL that failed (otherwise "fetch failed" is opaque).
export async function goFetch(path: string, init?: RequestInit): Promise<Response> {
  const url = `${GO_API}${path}`;
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(8000) });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[goFetch] ${init?.method ?? "GET"} ${url} → ${msg}`);
    return Response.json(
      {
        error: "backend_unreachable",
        message: "ARIA backend is offline or unreachable. Retry in a minute, or contact admin if this persists.",
        upstream: url,
        detail: msg,
      },
      { status: 502 },
    );
  }
}
// goFetchAuthorized wraps goFetch with session verification and JIT token injection.
// Node.js runtime only (requires next/headers).
export async function goFetchAuthorized(path: string, init?: RequestInit): Promise<Response> {
  const { cookies } = await import("next/headers");
  const { verifySession, sessionCookieName } = await import("@/lib/auth");
  const { getJitToken } = await import("@/lib/jit-token");

  const jar = await cookies();
  const sessionToken = jar.get(sessionCookieName())?.value;
  const session = await verifySession(sessionToken);
  if (!session) {
    return Response.json({ error: "unauthenticated", message: "Valid session required." }, { status: 401 });
  }

  let token: string;
  try {
    token = await getJitToken({ sub: session.email, tenantId: session.tenantId, role: session.role, sat: session.sat, jti: session.jti, mfa: session.mfa === true });
  } catch (e) {
    const { isJitSessionUnavailable } = await import("@/lib/jit-token");
    if (isJitSessionUnavailable(e)) {
      return Response.json({ error: "session_check_unavailable" }, { status: 503, headers: { "Retry-After": "5" } });
    }
    throw e;
  }
  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${token}`);
  headers.set("X-Initiated-By", session.email);
  headers.set("X-User-Role", session.role);

  return goFetch(path, { ...init, headers });
}
