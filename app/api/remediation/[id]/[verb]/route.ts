import { remediationProxy } from "../../route";
import { remediationUpstreamTimeoutMs } from "@/lib/remediation-timeout";
import { callUpstream, defaultUpstreamDeps } from "@/lib/bff-upstream";
import { isRemediationId, planRemediationRollback, validateNewRequestId } from "@/lib/api/remediation";
import { planRemediationEvidence, shapeRemediationEvidence, validateRemediationEvidence } from "@/lib/api/remediation-evidence";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Above the execute upstream budget, so the platform does not cut the function
// off before the backend's own verification deadline.
export const maxDuration = 180;

// BFF proxy → approve, reject, execute or ask to roll back one remediation.
//
// The id and verb come from the path and are passed through; neither is
// authority. The backend re-reads the row under this tenant's RLS, so an id
// belonging to another tenant is not refused — it is not found.
//
// approve and reject need approveRemediation. execute needs it too: carrying
// out an approved change is an approver's act, not a requester's, and letting
// the person who asked also be the person who applies it would collapse the
// separation the approval exists to create.
//
// rollback creates a new request that needs its own approval; nothing is restored by this call.
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string; verb: string }> },
): Promise<Response> {
  const { id, verb } = await params;
  if (verb === "rollback") return rollback(id);
  if (!["approve", "reject", "execute"].includes(verb)) {
    return Response.json({ error: "unknown_action" }, { status: 404 });
  }
  if (!isRemediationId(id)) return Response.json({ error: "not_found" }, { status: 404 });
  const body = await req.text();
  return remediationProxy(
    req,
    "POST",
    `/api/remediation/${encodeURIComponent(id)}/${verb}`,
    body,
    "approveRemediation",
    remediationUpstreamTimeoutMs(verb),
  );
}

async function rollback(id: string): Promise<Response> {
  const session = await defaultUpstreamDeps.getSession();
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });
  const plan = planRemediationRollback(session.role, id);
  if (!plan.ok) return Response.json({ error: plan.error }, { status: plan.status });
  return callUpstream(
    {
      path: plan.path,
      method: "POST",
      timeoutMs: remediationUpstreamTimeoutMs("rollback"),
      validate: validateNewRequestId,
    },
    { ...defaultUpstreamDeps, getSession: async () => session },
  );
}

// GET is for one verb only: the evidence of one remediation (viewRemediationEvidence, which includes AUDITOR).
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string; verb: string }> },
): Promise<Response> {
  const { id, verb } = await params;
  if (verb !== "evidence") return Response.json({ error: "unknown_action" }, { status: 404 });
  const session = await defaultUpstreamDeps.getSession();
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });
  const plan = planRemediationEvidence(session.role, id);
  if (!plan.ok) return Response.json({ error: plan.error }, { status: plan.status });
  return callUpstream(
    { path: plan.path, validate: validateRemediationEvidence, transform: (b) => shapeRemediationEvidence(b, id) },
    { ...defaultUpstreamDeps, getSession: async () => session },
  );
}
