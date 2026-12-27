import { callUpstream, defaultUpstreamDeps, type UpstreamDeps } from "@/lib/bff-upstream";
import { roleMayCallApi } from "@/lib/api-authz";
import {
  LICENSE_POLICY_BODY_LIMIT,
  LICENSE_POLICY_PATH,
  planLicensePolicyUpdate,
  validateLicensePolicy,
} from "@/lib/api/code-licenses";

/**
 * BFF for software component licence rules.
 * GET: any role allowed to read code security / findings.
 * PUT: ADMIN with two-step verification only (enforced here and in Go).
 * CSRF same-origin enforcement runs in middleware.ts.
 */

const noStore = (res: Response): Response => {
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "private, no-store");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
};

export async function getLicensePolicy(deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return noStore(Response.json({ error: "authentication_required" }, { status: 401 }));
  if (!roleMayCallApi(session.role, LICENSE_POLICY_PATH, "GET")) {
    return noStore(Response.json({ error: "forbidden", message: "your role cannot read licence rules" }, { status: 403 }));
  }
  return noStore(
    await callUpstream(
      { path: LICENSE_POLICY_PATH, validate: validateLicensePolicy },
      { ...deps, getSession: async () => session },
    ),
  );
}

export async function updateLicensePolicy(req: Request, deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return noStore(Response.json({ error: "authentication_required" }, { status: 401 }));
  if (session.role !== "ADMIN" || !roleMayCallApi(session.role, LICENSE_POLICY_PATH, "PUT")) {
    return noStore(
      Response.json({ error: "organisation_admin_only", message: "only an administrator can change licence rules" }, { status: 403 }),
    );
  }
  if (session.mfa !== true) {
    return noStore(Response.json({ error: "mfa_required", message: "two-step verification is required" }, { status: 403 }));
  }
  const raw = await req.text();
  if (Buffer.byteLength(raw) > LICENSE_POLICY_BODY_LIMIT) {
    return noStore(Response.json({ error: "payload_too_large", message: "The request is too large." }, { status: 413 }));
  }
  let input: unknown = null;
  try {
    input = JSON.parse(raw);
  } catch {
    // Not JSON: the plan refuses it.
  }
  const plan = planLicensePolicyUpdate(input);
  if (!plan.ok) {
    return noStore(Response.json({ error: plan.error, message: plan.message }, { status: plan.status }));
  }
  return noStore(
    await callUpstream(
      {
        path: LICENSE_POLICY_PATH,
        method: "PUT",
        contentType: "application/json",
        body: plan.body,
        validate: validateLicensePolicy,
      },
      { ...deps, getSession: async () => session },
    ),
  );
}
