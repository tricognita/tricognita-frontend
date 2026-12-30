import { callUpstream, defaultUpstreamDeps, type UpstreamDeps } from "@/lib/bff-upstream";
import { toCodeToCloudReport } from "@/lib/api/codetocloud";

const MAX_BODY_BYTES = 1 << 20;

/**
 * POST /api/codetocloud: deterministic code-to-cloud finding correlation.
 * Enforces session auth, 1 MiB body cap, valid JSON object, and fail-closed validation.
 */
export async function postCodeToCloudRoute(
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
      path: "/api/codetocloud",
      method: "POST",
      body: raw,
      timeoutMs: 15_000,
      validate: (body) =>
        toCodeToCloudReport(body) ? null : "unexpected codetocloud report shape",
    },
    { ...deps, getSession: async () => session },
  );
}
