import { callUpstream } from "@/lib/bff-upstream";
import { SCAN_ID, checkResultsQuery, upstreamValidators } from "@/lib/api/scans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 20;

/**
 * GET /api/scans/{id}/results: normalised results. Only the documented filters (verdict, severity, service, framework,
 * q, limit, cursor) are forwarded, each re-validated, so the browser cannot smuggle anything else upstream.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  const q = checkResultsQuery(new URL(req.url).searchParams);
  return callUpstream({
    path: `/api/scans/${encodeURIComponent(id)}/results${q.ok && q.value ? `?${q.value}` : ""}`,
    timeoutMs: 15_000,
    precheck: () =>
      !SCAN_ID.test(id)
        ? Response.json({ error: "invalid_id" }, { status: 400 })
        : q.ok
          ? null
          : Response.json({ error: q.error }, { status: 400 }),
    validate: upstreamValidators.results,
  });
}
