import { callUpstream, defaultUpstreamDeps, type UpstreamDeps } from "@/lib/bff-upstream";
import { toCodeScanHCLResult } from "@/lib/api/codescan-hcl";

const MAX_BODY_BYTES = 1 << 20;

/**
 * POST /api/codescan/hcl: raw Terraform HCL snippet scan. Enforces session auth,
 * non-empty input, 1 MiB body cap, and fail-closed validation on the response.
 */
export async function postCodeScanHCLRoute(
  req: Request,
  deps: UpstreamDeps = defaultUpstreamDeps,
): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });

  const raw = await req.text();
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) {
    return Response.json({ error: "payload_too_large" }, { status: 413 });
  }
  if (!raw.trim()) {
    return Response.json({ error: "empty_body" }, { status: 400 });
  }

  return callUpstream(
    {
      path: "/api/codescan/hcl",
      method: "POST",
      body: raw,
      contentType: "text/plain; charset=utf-8",
      timeoutMs: 15_000,
      validate: (body) => (toCodeScanHCLResult(body) ? null : "unexpected codescan hcl shape"),
    },
    { ...deps, getSession: async () => session },
  );
}
