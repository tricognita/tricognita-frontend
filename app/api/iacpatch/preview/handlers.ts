import { callUpstream, defaultUpstreamDeps, type UpstreamDeps } from "@/lib/bff-upstream";
import { toIaCPatchProposal } from "@/lib/api/iacpatch";

const MAX_BODY_BYTES = 1 << 20;

/**
 * POST /api/iacpatch/preview: strictly dry-run patch preview. Enforces session auth,
 * 1 MiB body cap, valid JSON object, and rejects any response where DryRun !== true.
 */
export async function postIaCPatchPreviewRoute(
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
      path: "/api/iacpatch/preview",
      method: "POST",
      body: raw,
      timeoutMs: 15_000,
      validate: (body) =>
        toIaCPatchProposal(body) ? null : "unexpected or non-dry-run iacpatch shape",
    },
    { ...deps, getSession: async () => session },
  );
}
