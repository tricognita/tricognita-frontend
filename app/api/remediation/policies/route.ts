import { callUpstream, defaultUpstreamDeps, type UpstreamCall, type UpstreamSession } from "@/lib/bff-upstream";
import { planPolicyList, planPolicyCreate, shapePolicies, validatePolicies, type GovernancePlan } from "@/lib/api/remediation-governance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// BFF proxy → list the latest version of each remediation policy, or store a new version.
// The role is checked here before the Go API is called, and the Go API decides again (including MFA). The tenant
// comes only from the session.

const unauthenticated = () => Response.json({ error: "authentication_required" }, { status: 401 });
const refused = (p: Extract<GovernancePlan, { ok: false }>) => Response.json({ error: p.error, message: p.message }, { status: p.status });
const forward = (session: UpstreamSession, call: UpstreamCall) => callUpstream(call, { ...defaultUpstreamDeps, getSession: async () => session });

export async function GET(): Promise<Response> {
  const session = await defaultUpstreamDeps.getSession();
  if (!session) return unauthenticated();
  const plan = planPolicyList(session.role);
  if (!plan.ok) return refused(plan);
  return forward(session, { path: plan.path, validate: validatePolicies, transform: shapePolicies });
}

export async function POST(req: Request): Promise<Response> {
  const session = await defaultUpstreamDeps.getSession();
  if (!session) return unauthenticated();
  const plan = planPolicyCreate(session.role, await req.text());
  if (!plan.ok) return refused(plan);
  return forward(session, { path: plan.path, method: "POST", body: plan.body, contentType: "application/json" });
}
