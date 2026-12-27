import { callUpstream, defaultUpstreamDeps, type UpstreamDeps } from "@/lib/bff-upstream";
import { roleMayCallApi } from "@/lib/api-authz";
import { K8S_CLUSTERS_PATH, validateK8sClusters } from "@/lib/api/k8s-clusters";

/** BFF handler for GET /api/k8s/clusters, matching the neighbouring Kubernetes read (/api/k8s/coverage). */
export async function getK8sClusters(deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });
  if (!roleMayCallApi(session.role, K8S_CLUSTERS_PATH, "GET")) {
    return Response.json({ error: "forbidden", message: "your role cannot read running Kubernetes clusters" }, { status: 403 });
  }
  return callUpstream(
    {
      path: K8S_CLUSTERS_PATH,
      method: "GET",
      timeoutMs: 10_000,
      validate: validateK8sClusters,
    },
    { ...deps, getSession: async () => session },
  );
}
