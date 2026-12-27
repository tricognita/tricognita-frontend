import { callUpstream, defaultUpstreamDeps, type UpstreamDeps } from "@/lib/bff-upstream";
import { roleMayCallApi } from "@/lib/api-authz";
import { CODE_RULE_PARITY_PATH, validateCodeRuleParity } from "@/lib/api/code-rule-parity";

/** BFF handler for GET /api/code/rule-parity, matching the neighbouring code security reads. */
export async function getCodeRuleParity(deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });
  if (!roleMayCallApi(session.role, CODE_RULE_PARITY_PATH, "GET")) {
    return Response.json({ error: "forbidden", message: "your role cannot read code rule parity" }, { status: 403 });
  }
  return callUpstream(
    {
      path: CODE_RULE_PARITY_PATH,
      method: "GET",
      timeoutMs: 10_000,
      validate: validateCodeRuleParity,
    },
    { ...deps, getSession: async () => session },
  );
}
