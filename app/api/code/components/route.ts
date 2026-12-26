import { callUpstream } from "@/lib/bff-upstream";
import { isObj } from "@/lib/api/code-scans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/code/components: search the components of the tenant's bills of materials. Only the known filters are forwarded. */
export async function GET(req: Request): Promise<Response> {
  const from = new URL(req.url).searchParams;
  const q = new URLSearchParams();
  for (const k of ["q", "sbom", "vulnerable", "offset"]) {
    const v = from.get(k);
    if (v) q.set(k, v);
  }
  return callUpstream({
    path: `/api/code/components${q.size ? `?${q}` : ""}`,
    validate: (b) => (isObj(b) && Array.isArray(b.components) && typeof b.total === "number" && isObj(b.vulnerability_data) ? null : "missing components"),
  });
}
