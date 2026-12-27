import { callUpstream } from "@/lib/bff-upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** GET /api/aws/identities: the identities of the session's tenant by risk, or one in detail. Only the parameters listed here are forwarded. */
export async function GET(req: Request): Promise<Response> {
  const from = new URL(req.url).searchParams;
  const q = new URLSearchParams();
  for (const k of ["id"]) {
    const v = from.get(k);
    if (v) q.set(k, v);
  }
  return callUpstream({
    path: `/api/aws/identities${q.size ? `?${q}` : ""}`,
    validate: (b) => (isObj(b) && (Array.isArray(b.identities) || isObj(b.identity)) ? null : "missing identities"),
  });
}
