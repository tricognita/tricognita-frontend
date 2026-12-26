import { callUpstream } from "@/lib/bff-upstream";
import { SCAN_ID, isObj } from "@/lib/api/code-scans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/code/scans/{id}/drift: the resources of the code compared with the last scan of their account. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  return callUpstream({
    path: `/api/code/scans/${encodeURIComponent(id)}/drift`,
    precheck: () => (SCAN_ID.test(id) ? null : Response.json({ error: "invalid_id" }, { status: 400 })),
    validate: (b) => (isObj(b) && Array.isArray(b.rows) && isObj(b.counts) && typeof b.status === "string" ? null : "missing comparison"),
  });
}
