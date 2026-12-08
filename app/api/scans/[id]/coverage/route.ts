import { callUpstream } from "@/lib/bff-upstream";
import { SCAN_ID, upstreamValidators } from "@/lib/api/scans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

/** GET /api/scans/{id}/coverage: every check expected for the scope, its verdict and why it was not assessed. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  return callUpstream({
    path: `/api/scans/${encodeURIComponent(id)}/coverage`,
    timeoutMs: 15_000,
    precheck: () => (SCAN_ID.test(id) ? null : Response.json({ error: "invalid_id" }, { status: 400 })),
    validate: upstreamValidators.coverage,
  });
}
