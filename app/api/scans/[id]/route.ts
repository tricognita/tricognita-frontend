import { callUpstream } from "@/lib/bff-upstream";
import { SCAN_ID, shapeScanList, upstreamValidators } from "@/lib/api/scans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

/** GET /api/scans/{id}: one scan's status, engine and summary. Another tenant's id answers 404 from the Go API. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  return callUpstream({
    path: `/api/scans/${encodeURIComponent(id)}`,
    timeoutMs: 10_000,
    precheck: () => (SCAN_ID.test(id) ? null : Response.json({ error: "invalid_id" }, { status: 400 })),
    validate: upstreamValidators.scan,
    transform: (b, session) => shapeScanList(b, session.role),
  });
}
