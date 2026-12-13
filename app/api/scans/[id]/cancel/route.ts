import { callUpstream } from "@/lib/bff-upstream";
import { SCAN_ID } from "@/lib/api/scans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

/**
 * POST /api/scans/{id}/cancel: ADMIN or SECOPS (edge MUTATION_POLICY; the Go API checks scan:write again). No body is
 * forwarded. A queued scan is cancelled at once; a running one is asked to stop, and its status says so.
 */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  const res = await callUpstream({
    path: `/api/scans/${encodeURIComponent(id)}/cancel`,
    method: "POST",
    contentType: "application/json",
    body: "{}",
    timeoutMs: 10_000,
    precheck: () => (SCAN_ID.test(id) ? null : Response.json({ error: "invalid_id" }, { status: 400 })),
  });
  // A confirmed 2xx with no body is relayed as an acknowledgement, never as "cancelled": the scan's status says that.
  if (res.ok && res.body === null) return Response.json({ accepted: true }, { status: res.status });
  return res;
}
