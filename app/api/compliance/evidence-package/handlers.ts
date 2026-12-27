import { roleMayCallApi } from "@/lib/api-authz";
import { backendTimeout, backendUnreachable, defaultUpstreamDeps, describeFetchError, refusalFor, type UpstreamDeps } from "@/lib/bff-upstream";
import { isJitSessionUnavailable } from "@/lib/jit-token";
import { invalidPathParam, isSafeUpstreamPath } from "@/lib/upstream-path";
import {
  EVIDENCE_PACKAGE_PATH,
  evidencePackageFallbackName,
  safeFilenameFromDisposition,
  validateEvidencePackageFramework,
} from "@/lib/evidence-package";

/**
 * Streams the auditor evidence package ZIP straight through from the Go API without buffering it in memory.
 * Refuses unauthenticated callers, roles without viewEvidence, and invalid framework parameters.
 */
const TIMEOUT_MS = 55_000;

export async function downloadEvidencePackageRoute(req: Request, deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });
  if (!roleMayCallApi(session.role, EVIDENCE_PACKAGE_PATH, "GET")) {
    return Response.json({ error: "forbidden", message: "Your role cannot download the auditor package." }, { status: 403 });
  }

  const rawFramework = new URL(req.url).searchParams.get("framework");
  const check = validateEvidencePackageFramework(rawFramework);
  if (!check.ok) {
    return Response.json({ error: check.error, message: check.message }, { status: 400 });
  }

  const secret = deps.secret();
  if (secret instanceof Response) return secret;

  const path = `${EVIDENCE_PACKAGE_PATH}?framework=${encodeURIComponent(check.value)}`;
  if (!isSafeUpstreamPath(path)) return invalidPathParam();

  let token: string;
  try {
    token = await deps.mintToken(session);
  } catch (e) {
    if (isJitSessionUnavailable(e)) {
      return Response.json({ error: "session_check_unavailable" }, { status: 503, headers: { "Retry-After": "5" } });
    }
    throw e;
  }

  let upstream: Response;
  try {
    upstream = await deps.fetch(`${deps.goApi}${path}`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Initiated-By": session.email,
        "X-User-Role": session.role,
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    console.error(`[evidence-package] GET ${EVIDENCE_PACKAGE_PATH} failed: ${describeFetchError(e)}`);
    if (e instanceof Error && e.name === "TimeoutError") return backendTimeout(Math.round(TIMEOUT_MS / 1000));
    return backendUnreachable();
  }

  if (!upstream.ok) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await upstream.text());
    } catch {
      parsed = undefined;
    }
    return refusalFor(upstream.status, parsed, upstream.headers);
  }

  const contentType = (upstream.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (contentType !== "application/zip" || !upstream.body) {
    void upstream.body?.cancel().catch(() => {});
    return Response.json(
      { error: "backend_incomplete", message: "The Tricognita API answered, but not with a ZIP archive. Nothing was downloaded." },
      { status: 502 },
    );
  }

  const filename = safeFilenameFromDisposition(
    upstream.headers.get("content-disposition"),
    evidencePackageFallbackName(check.value),
  );
  const headers = new Headers({
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Type": "application/zip",
    "Content-Disposition": `attachment; filename="${filename}"`,
  });
  const length = upstream.headers.get("content-length");
  if (length && /^\d+$/.test(length)) headers.set("Content-Length", length);

  return new Response(upstream.body, { status: 200, headers });
}
