import { callUpstream, defaultUpstreamDeps, type UpstreamDeps } from "@/lib/bff-upstream";
import { toK8sImageInventory } from "@/lib/api/k8s-images";

const MAX_BODY_BYTES = 1 << 20;

/**
 * POST /api/k8s/images: raw YAML/JSON manifest image inventory extraction. Enforces
 * session auth, non-empty input, 1 MiB body cap, and fail-closed response validation.
 */
export async function postK8sImagesRoute(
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

  const ct = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const contentType = ct === "application/json" ? "application/json" : "application/x-yaml";

  return callUpstream(
    {
      path: "/api/k8s/images",
      method: "POST",
      body: raw,
      contentType,
      timeoutMs: 15_000,
      validate: (body) => (toK8sImageInventory(body) ? null : "unexpected k8s images shape"),
    },
    { ...deps, getSession: async () => session },
  );
}
