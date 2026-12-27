import { callUpstream } from "@/lib/bff-upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** GET /api/aws/security-graph: the security graph of the session's tenant, or one node of it. Only the parameters listed here are forwarded. */
export async function GET(req: Request): Promise<Response> {
  const from = new URL(req.url).searchParams;
  const q = new URLSearchParams();
  for (const k of ["q", "kind", "node", "depth"]) {
    const v = from.get(k);
    if (v) q.set(k, v);
  }
  return callUpstream({
    path: `/api/aws/security-graph${q.size ? `?${q}` : ""}`,
    validate: (b) => (isObj(b) && Array.isArray(b.nodes) ? null : "missing security-graph"),
  });
}
