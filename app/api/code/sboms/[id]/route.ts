import { callUpstream } from "@/lib/bff-upstream";
import { SCAN_ID } from "@/lib/api/code-scans";
import { isSbom } from "@/lib/api/sboms";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/code/sboms/{id}: one bill of materials. Another tenant's id answers 404 from the API. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  return callUpstream({
    path: `/api/code/sboms/${encodeURIComponent(id)}`,
    precheck: () => (SCAN_ID.test(id) ? null : Response.json({ error: "invalid_id" }, { status: 400 })),
    validate: (b) => (isSbom(b) ? null : "missing document"),
  });
}
