import { callUpstream } from "@/lib/bff-upstream";
import { SCAN_ID, isCodeScan, isObj } from "@/lib/api/code-scans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/code/scans/{id}: one code scan with its files and findings. Another tenant's id answers 404 from the API. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  return callUpstream({
    path: `/api/code/scans/${encodeURIComponent(id)}`,
    precheck: () => (SCAN_ID.test(id) ? null : Response.json({ error: "invalid_id" }, { status: 400 })),
    validate: (b) => (isCodeScan(b) && isObj(b) && Array.isArray(b.files) ? null : "missing scan"),
  });
}
