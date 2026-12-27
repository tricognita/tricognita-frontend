import { callUpstream, defaultUpstreamDeps, type UpstreamDeps } from "@/lib/bff-upstream";
import { roleMayCallApi } from "@/lib/api-authz";
import { planSbomLicensesRequest, validateSbomLicensesPage } from "@/lib/api/code-licenses";

/** BFF for evaluated licences of one software bill of materials (GET /api/code/sboms/{id}/licenses). */

const noStore = (res: Response): Response => {
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "private, no-store");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
};

export async function getSbomLicenses(
  req: Request,
  id: string,
  deps: UpstreamDeps = defaultUpstreamDeps,
): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return noStore(Response.json({ error: "authentication_required" }, { status: 401 }));
  if (!roleMayCallApi(session.role, `/api/code/sboms/${encodeURIComponent(id)}/licenses`, "GET")) {
    return noStore(Response.json({ error: "forbidden", message: "your role cannot read component licences" }, { status: 403 }));
  }
  const plan = planSbomLicensesRequest(id, req.url);
  if (!plan.ok) {
    return noStore(Response.json({ error: plan.error, message: plan.message }, { status: plan.status }));
  }
  return noStore(
    await callUpstream(
      { path: plan.path, validate: validateSbomLicensesPage },
      { ...deps, getSession: async () => session },
    ),
  );
}
