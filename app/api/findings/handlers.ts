import { callUpstream, defaultUpstreamDeps, type UpstreamDeps } from "@/lib/bff-upstream";
import { planFindingRequest, planFindingsRequest, validateFinding, validateFindingsPage } from "@/lib/api/current-findings";

/** BFF for findings (read only). Only the contract's query parameters reach the Go API; responses are shape-checked. */
const refuse = (status: number, message: string) => Response.json({ error: status === 404 ? "not_found" : "invalid_request", message }, { status });

export async function listFindings(req: Request, deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const plan = planFindingsRequest(req.url);
  if (!plan.ok) return refuse(plan.status, plan.message);
  return callUpstream({ path: plan.path, validate: validateFindingsPage }, deps);
}

export async function getFinding(id: string, deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const plan = planFindingRequest(id);
  if (!plan.ok) return refuse(plan.status, plan.message);
  return callUpstream({ path: plan.path, validate: validateFinding }, deps);
}
