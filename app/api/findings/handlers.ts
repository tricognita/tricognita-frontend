import { callUpstream, defaultUpstreamDeps, type UpstreamDeps } from "@/lib/bff-upstream";
import { roleMayCallApi } from "@/lib/api-authz";
import { planOwnershipUpdate, validateAssignees } from "@/lib/api/finding-ownership";
import { planSlaPolicyUpdate, validateSlaPolicy } from "@/lib/api/finding-sla";
import { planFindingTicketRequest, validateFindingTicketResponse } from "@/lib/api/finding-ticket";
import {
  AI_EXPLAIN_BODY_LIMIT,
  AI_EXPLAIN_SETTINGS_PATH,
  planAiExplainSettingsUpdate,
  planExplainRequest,
  validateAiExplainSettings,
  validateFindingExplanation,
} from "@/lib/api/finding-explain";
import { canDo } from "@/lib/rbac";
import type { Role } from "@/lib/auth";
import { planFindingRequest, planFindingsRequest, validateFinding, validateFindingsPage, type Plan } from "@/lib/api/current-findings";

/**
 * BFF for findings. Only the contract's query parameters and fields reach the Go API; responses are shape-checked.
 * Writing ownership and listing the assignable people are for the manageExceptions roles, the deadline policy and
 * AI explanation settings are for ADMIN (with MFA for AI settings), as in Go.
 */
const refuse = (status: number, message: string) => Response.json({ error: status === 404 ? "not_found" : "invalid_request", message }, { status });

const noStore = (res: Response): Response => {
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "private, no-store");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
};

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

export async function getFindingTicket(id: string, deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });
  const authPath = `/api/findings/${encodeURIComponent(id)}/ticket`;
  if (!roleMayCallApi(session.role, authPath, "GET")) {
    return Response.json({ error: "forbidden", message: "your role cannot read finding tickets" }, { status: 403 });
  }
  const plan = planFindingTicketRequest(id);
  if (!plan.ok) return refuse(plan.status, plan.message);
  return noStore(
    await callUpstream(
      { path: plan.path, validate: validateFindingTicketResponse },
      { ...deps, getSession: async () => session },
    ),
  );
}

const MAX_BODY = 8 * 1024;

/** 401 without a session, 403 for a role that may not assign; otherwise the deps with the session resolved once. */
async function assignerGate(path: string, method: string, deps: UpstreamDeps): Promise<{ refused: Response } | { refused: null; deps: UpstreamDeps }> {
  const session = await deps.getSession();
  if (!session) return { refused: Response.json({ error: "authentication_required" }, { status: 401 }) };
  if (!roleMayCallApi(session.role, path, method) || !canDo(session.role as Role, "manageExceptions")) {
    return { refused: Response.json({ error: "forbidden", message: "your role cannot assign findings" }, { status: 403 }) };
  }
  return { refused: null, deps: { ...deps, getSession: async () => session } };
}

export async function listAssignees(deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const path = "/api/findings/assignees";
  const g = await assignerGate(path, "GET", deps);
  return g.refused ?? callUpstream({ path, validate: validateAssignees }, g.deps);
}

export async function updateOwnership(req: Request, id: string, deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const g = await assignerGate("/api/findings/x/ownership", "PUT", deps);
  if (g.refused) return g.refused;
  const raw = await req.text();
  if (Buffer.byteLength(raw) > MAX_BODY) return Response.json({ error: "payload_too_large", message: "The request is too large." }, { status: 413 });
  let input: unknown = null;
  try {
    input = JSON.parse(raw);
  } catch {
    // Not JSON: the plan refuses it.
  }
  const plan = planOwnershipUpdate(id, input);
  if (!plan.ok) return refuse(plan.status, plan.message);
  return callUpstream({ path: plan.path, method: "PUT", contentType: "application/json", body: plan.body, validate: validateFinding }, g.deps);
}

const SLA_PATH = "/api/findings/sla-policy";

export async function getSlaPolicy(deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  return callUpstream({ path: SLA_PATH, validate: validateSlaPolicy }, deps);
}

export async function updateSlaPolicy(req: Request, deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });
  if (!roleMayCallApi(session.role, SLA_PATH, "PUT")) {
    return Response.json({ error: "forbidden", message: "only an administrator can change the deadlines" }, { status: 403 });
  }
  const raw = await req.text();
  if (Buffer.byteLength(raw) > MAX_BODY) return Response.json({ error: "payload_too_large", message: "The request is too large." }, { status: 413 });
  let input: unknown = null;
  try {
    input = JSON.parse(raw);
  } catch {
    // Not JSON: the plan refuses it.
  }
  const plan = planSlaPolicyUpdate(input);
  if (!plan.ok) return refuse(plan.status, plan.message);
  return callUpstream(
    { path: SLA_PATH, method: "PUT", contentType: "application/json", body: plan.body, validate: validateSlaPolicy },
    { ...deps, getSession: async () => session },
  );
}

export async function getAiExplainSettings(deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });
  if (!roleMayCallApi(session.role, AI_EXPLAIN_SETTINGS_PATH, "GET")) {
    return Response.json({ error: "forbidden", message: "your role cannot read AI explanation settings" }, { status: 403 });
  }
  return noStore(
    await callUpstream(
      { path: AI_EXPLAIN_SETTINGS_PATH, validate: validateAiExplainSettings },
      { ...deps, getSession: async () => session },
    ),
  );
}

export async function updateAiExplainSettings(req: Request, deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });
  if (!roleMayCallApi(session.role, AI_EXPLAIN_SETTINGS_PATH, "PUT")) {
    return Response.json({ error: "forbidden", message: "only an administrator can change AI explanation settings" }, { status: 403 });
  }
  if (session.mfa !== true) {
    return Response.json({ error: "mfa_required", message: "two-step verification is required" }, { status: 403 });
  }
  const raw = await req.text();
  if (Buffer.byteLength(raw) > AI_EXPLAIN_BODY_LIMIT) {
    return Response.json({ error: "payload_too_large", message: "The request is too large." }, { status: 413 });
  }
  let input: unknown = null;
  try {
    input = JSON.parse(raw);
  } catch {
    // Not JSON: the plan refuses it.
  }
  const plan = planAiExplainSettingsUpdate(input);
  if (!plan.ok) return refuse(plan.status, plan.message);
  return noStore(
    await callUpstream(
      { path: plan.path, method: "PUT", contentType: "application/json", body: plan.body, validate: validateAiExplainSettings },
      { ...deps, getSession: async () => session },
    ),
  );
}

export async function explainFinding(req: Request, id: string, deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });
  const authPath = `/api/findings/${encodeURIComponent(id)}/explain`;
  if (!roleMayCallApi(session.role, authPath, "POST")) {
    return Response.json({ error: "forbidden", message: "your role cannot explain findings" }, { status: 403 });
  }
  const raw = await req.text();
  if (Buffer.byteLength(raw) > AI_EXPLAIN_BODY_LIMIT) {
    return Response.json({ error: "payload_too_large", message: "The request is too large." }, { status: 413 });
  }
  const plan = planExplainRequest(id, raw);
  if (!plan.ok) return refuse(plan.status, plan.message);
  return noStore(
    await callUpstream(
      {
        path: plan.path,
        method: "POST",
        timeoutMs: 60_000,
        contentType: "application/json",
        body: plan.body,
        validate: validateFindingExplanation,
      },
      { ...deps, getSession: async () => session },
    ),
  );
}
