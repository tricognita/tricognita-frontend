import { callUpstream, defaultUpstreamDeps, type UpstreamDeps } from "@/lib/bff-upstream";
import { roleMayCallApi } from "@/lib/api-authz";
import {
  API_KEY_POLICY_PATH,
  planApiKeyPolicyUpdate,
  planApiKeyRotate,
  validateApiKeyPolicy,
  validateApiKeyRotation,
} from "@/lib/api/api-keys";

/**
 * BFF handlers for API key lifetime policy and rotation (API/api_key_rotation.go).
 *
 * The Go API enforces ADMIN + MFA authoritatively via the signed JIT token; these handlers
 * enforce session, role and MFA checks first, cap body size at 4 KiB (matching Go), allow-list
 * request fields, validate response shapes, and mark every response non-cacheable.
 */

const MAX_BODY_BYTES = 4 * 1024;

function withNoStore(res: Response): Response {
  const out = new Response(res.body, res);
  out.headers.set("Cache-Control", "no-store, private");
  out.headers.set("Pragma", "no-cache");
  return out;
}

async function readJsonBody(req: Request): Promise<{ ok: true; value: unknown } | { ok: false; res: Response }> {
  const raw = await req.text();
  if (Buffer.byteLength(raw) > MAX_BODY_BYTES) {
    return {
      ok: false,
      res: withNoStore(Response.json({ error: "payload_too_large", message: "The request is too large." }, { status: 413 })),
    };
  }
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return {
      ok: false,
      res: withNoStore(Response.json({ error: "invalid_body", message: "The request body must be a JSON object." }, { status: 400 })),
    };
  }
}

export async function getApiKeyPolicy(deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return withNoStore(Response.json({ error: "authentication_required" }, { status: 401 }));
  if (!roleMayCallApi(session.role, API_KEY_POLICY_PATH, "GET")) {
    return withNoStore(Response.json({ error: "organisation_admin_only" }, { status: 403 }));
  }
  return withNoStore(
    await callUpstream(
      { path: API_KEY_POLICY_PATH, validate: validateApiKeyPolicy },
      { ...deps, getSession: async () => session },
    ),
  );
}

export async function updateApiKeyPolicy(req: Request, deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return withNoStore(Response.json({ error: "authentication_required" }, { status: 401 }));
  if (!roleMayCallApi(session.role, API_KEY_POLICY_PATH, "PUT")) {
    return withNoStore(Response.json({ error: "organisation_admin_only" }, { status: 403 }));
  }
  if (session.mfa !== true) {
    return withNoStore(Response.json({ error: "mfa_required" }, { status: 403 }));
  }
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.res;
  const plan = planApiKeyPolicyUpdate(parsed.value);
  if (!plan.ok) {
    return withNoStore(Response.json({ error: "invalid_body", message: plan.message }, { status: plan.status }));
  }
  return withNoStore(
    await callUpstream(
      {
        path: API_KEY_POLICY_PATH,
        method: "PUT",
        contentType: "application/json",
        body: plan.body,
        validate: validateApiKeyPolicy,
      },
      { ...deps, getSession: async () => session },
    ),
  );
}

export async function rotateApiKeyHandler(
  req: Request,
  id: string,
  deps: UpstreamDeps = defaultUpstreamDeps,
): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return withNoStore(Response.json({ error: "authentication_required" }, { status: 401 }));
  const routePath = `/api/api-keys/${encodeURIComponent(id)}/rotate`;
  if (!roleMayCallApi(session.role, routePath, "POST")) {
    return withNoStore(Response.json({ error: "organisation_admin_only" }, { status: 403 }));
  }
  if (session.mfa !== true) {
    return withNoStore(Response.json({ error: "mfa_required" }, { status: 403 }));
  }
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.res;
  const plan = planApiKeyRotate(id, parsed.value);
  if (!plan.ok) {
    return withNoStore(
      Response.json({ error: plan.status === 404 ? "key not found" : "invalid_body", message: plan.message }, { status: plan.status }),
    );
  }
  return withNoStore(
    await callUpstream(
      {
        path: plan.path,
        method: "POST",
        contentType: "application/json",
        body: plan.body,
        timeoutMs: 25_000,
        validate: validateApiKeyRotation,
      },
      { ...deps, getSession: async () => session },
    ),
  );
}
