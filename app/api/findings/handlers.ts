import { callUpstream, defaultUpstreamDeps, type UpstreamDeps } from "@/lib/bff-upstream";
import { planFindingRequest, planFindingsRequest, validateFinding, validateFindingsPage, type Plan } from "@/lib/api/current-findings";

/** BFF for findings (read only). Only the contract's query parameters reach the Go API; responses are shape-checked. */
const refuse = (status: number, message: string) => Response.json({ error: status === 404 ? "not_found" : "invalid_request", message }, { status });

// A bad request is refused in precheck, so only after the session is verified.
const relay = (plan: Plan, validate: (b: unknown) => string | null, deps: UpstreamDeps) =>
  callUpstream({ path: plan.ok ? plan.path : "/api/findings", precheck: () => (plan.ok ? null : refuse(plan.status, plan.message)), validate }, deps);

export async function listFindings(req: Request, deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const plan = planFindingsRequest(req.url);
  return relay(plan, validateFindingsPage, deps);
}

export async function getFinding(id: string, deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const plan = planFindingRequest(id);
  return relay(plan, validateFinding, deps);
}
