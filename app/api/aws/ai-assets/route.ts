import { callUpstream } from "@/lib/bff-upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** GET /api/aws/ai-assets: the AI asset inventory of the session's tenant. Only the account and region filters are forwarded. */
export async function GET(req: Request): Promise<Response> {
  const from = new URL(req.url).searchParams;
  const q = new URLSearchParams();
  for (const k of ["account", "region"]) {
    const v = from.get(k);
    if (v) q.set(k, v);
  }
  return callUpstream({
    path: `/api/aws/ai-assets${q.size ? `?${q}` : ""}`,
    validate: (b) => (isObj(b) && Array.isArray(b.accounts) && Array.isArray(b.regions) ? null : "missing inventory"),
  });
}
