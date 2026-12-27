import { getK8sCoverage } from "./handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

// GET /api/k8s/coverage: versioned benchmark coverage for Kubernetes workload and RBAC rules.
export const GET = (): Promise<Response> => getK8sCoverage();
