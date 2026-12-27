import { roleMayCallApi } from "@/lib/api-authz";
import { callUpstream, defaultUpstreamDeps, type UpstreamDeps } from "@/lib/bff-upstream";
import {
  CF_MAX_BODY_BYTES,
  CUSTOM_FRAMEWORKS_PATH,
  planCustomFrameworkChange,
  validateCustomFrameworkDetail,
  validateCustomFrameworkList,
} from "@/lib/api/custom-frameworks";

/**
 * BFF for custom compliance frameworks (API/custom_frameworks.go).
 * Reading matches viewControls (scan:read). Writing requires ADMIN + MFA (mirroring Go's checks).
 * CSRF same-origin verification runs in middleware.ts on all state-changing requests.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function listCustomFrameworks(deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });
  if (!roleMayCallApi(session.role, CUSTOM_FRAMEWORKS_PATH, "GET")) {
    return Response.json({ error: "forbidden", message: "Your role cannot read custom frameworks." }, { status: 403 });
  }
  return callUpstream(
    { path: CUSTOM_FRAMEWORKS_PATH, validate: validateCustomFrameworkList },
    { ...deps, getSession: async () => session },
  );
}

export async function getCustomFramework(id: string, deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });
  if (!roleMayCallApi(session.role, `${CUSTOM_FRAMEWORKS_PATH}/${id}`, "GET")) {
    return Response.json({ error: "forbidden", message: "Your role cannot read custom frameworks." }, { status: 403 });
  }
  if (!UUID.test(id)) return Response.json({ error: "not_found", message: "Framework not found." }, { status: 404 });
  return callUpstream(
    { path: `${CUSTOM_FRAMEWORKS_PATH}/${id.toLowerCase()}`, validate: validateCustomFrameworkDetail },
    { ...deps, getSession: async () => session },
  );
}

export async function changeCustomFramework(
  req: Request,
  method: "POST" | "PUT" | "DELETE",
  id = "",
  deps: UpstreamDeps = defaultUpstreamDeps,
): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });
  if (session.role !== "ADMIN" || !roleMayCallApi(session.role, CUSTOM_FRAMEWORKS_PATH, method)) {
    return Response.json(
      { error: "organisation_admin_only", message: "Only an administrator can change custom frameworks." },
      { status: 403 },
    );
  }
  if (session.mfa !== true) {
    return Response.json(
      { error: "mfa_required", message: "Sign in with your authenticator code to change custom frameworks." },
      { status: 403 },
    );
  }

  let input: unknown = null;
  if (method !== "DELETE") {
    const raw = await req.text();
    if (Buffer.byteLength(raw) > CF_MAX_BODY_BYTES) {
      return Response.json({ error: "payload_too_large", message: "The framework is too large." }, { status: 413 });
    }
    try {
      input = JSON.parse(raw);
    } catch {
      return Response.json({ error: "invalid_body", message: "The request body is not valid JSON." }, { status: 400 });
    }
  }

  const plan = planCustomFrameworkChange(method, id, input);
  if (!plan.ok) {
    return Response.json(
      { error: plan.status === 404 ? "not_found" : plan.status === 413 ? "payload_too_large" : "invalid_body", message: plan.message },
      { status: plan.status },
    );
  }

  return callUpstream(
    {
      path: plan.path,
      method,
      ...(plan.body ? { contentType: "application/json", body: plan.body } : {}),
      validate:
        method === "DELETE"
          ? (b) => ((b as { deleted?: unknown } | null)?.deleted === true ? null : "not confirmed")
          : validateCustomFrameworkDetail,
    },
    { ...deps, getSession: async () => session },
  );
}
