import { callUpstream, defaultUpstreamDeps, type UpstreamDeps } from "@/lib/bff-upstream";
import { roleMayCallApi } from "@/lib/api-authz";
import { K8S_COVERAGE_PATH, validateK8sCoverage } from "@/lib/api/k8s-coverage";

/** BFF handler for GET /api/k8s/coverage, matching the neighbouring Kubernetes read (/api/cloud/kspm). */
export async function getK8sCoverage(deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });
  if (!roleMayCallApi(session.role, K8S_COVERAGE_PATH, "GET")) {
    return Response.json({ error: "forbidden", message: "your role cannot read Kubernetes benchmark coverage" }, { status: 403 });
  }
  return callUpstream(
    {
      path: K8S_COVERAGE_PATH,
      method: "GET",
      timeoutMs: 10_000,
      validate: validateK8sCoverage,
    },
    { ...deps, getSession: async () => session },
  );
}
