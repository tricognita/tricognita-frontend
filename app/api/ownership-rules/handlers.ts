import { callUpstream, defaultUpstreamDeps, type UpstreamDeps } from "@/lib/bff-upstream";
import { roleMayCallApi } from "@/lib/api-authz";
import { RULES_PATH, planRuleChange, validateRule, validateRules } from "@/lib/api/ownership-rules";

/** BFF for ownership rules. Reading is for everyone who reads findings, changing for the roles that may assign, as in Go. */
const MAX_BODY = 8 * 1024;

export async function listRules(deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  return callUpstream({ path: RULES_PATH, validate: validateRules }, deps);
}

export async function changeRule(req: Request, method: "POST" | "PUT" | "DELETE", id = "", deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });
  if (!roleMayCallApi(session.role, RULES_PATH, method)) {
    return Response.json({ error: "forbidden", message: "your role cannot change ownership rules" }, { status: 403 });
  }
  const raw = await req.text();
  if (Buffer.byteLength(raw) > MAX_BODY) return Response.json({ error: "payload_too_large", message: "The request is too large." }, { status: 413 });
  let input: unknown = null;
  try {
    input = JSON.parse(raw);
  } catch {
    // Not JSON: the plan refuses it.
  }
  const plan = planRuleChange(method, id, input);
  if (!plan.ok) return Response.json({ error: plan.status === 404 ? "not_found" : "invalid_request", message: plan.message }, { status: plan.status });
  return callUpstream(
    {
      path: plan.path,
      method,
      ...(plan.body ? { contentType: "application/json", body: plan.body } : {}),
      validate: method === "DELETE" ? (b) => ((b as { deleted?: unknown } | null)?.deleted === true ? null : "not confirmed") : validateRule,
    },
    { ...deps, getSession: async () => session },
  );
}
