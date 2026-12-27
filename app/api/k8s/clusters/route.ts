import { getK8sClusters } from "./handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

// GET /api/k8s/clusters: latest reported runs for Kubernetes clusters pushed by the customer.
export const GET = (): Promise<Response> => getK8sClusters();
