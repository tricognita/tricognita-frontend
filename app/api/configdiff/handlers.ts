import { callUpstream, defaultUpstreamDeps, type UpstreamDeps } from "@/lib/bff-upstream";
import { toConfigDiffResult } from "@/lib/api/configdiff";

const MAX_BODY_BYTES = 1 << 20;

/**
 * POST /api/configdiff: enforces session auth, 1 MiB body cap, valid JSON object,
 * and fail-closed validation on the deterministic diff response.
 */
export async function postConfigDiffRoute(
  req: Request,
  deps: UpstreamDeps = defaultUpstreamDeps,
): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });

  const raw = await req.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
    return Response.json({ error: "payload_too_large" }, { status: 413 });
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return Response.json({ error: "invalid_json" }, { status: 400 });
    }
  } catch {
    return Response.json({ error: "invalid_json" }, { status: 400 });
  }

  return callUpstream(
    {
      path: "/api/configdiff",
      method: "POST",
      body: raw,
      timeoutMs: 15_000,
      validate: (body) => (toConfigDiffResult(body) ? null : "unexpected configdiff shape"),
    },
    { ...deps, getSession: async () => session },
  );
}
