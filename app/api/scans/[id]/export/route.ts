import { callUpstream } from "@/lib/bff-upstream";
import { SCAN_ID, checkExportFormat } from "@/lib/api/scans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/scans/{id}/export?format=csv|json: the server's own file (every row, no filter, formula-injection-safe CSV),
 * relayed byte for byte so the download matches the server. Only a 2xx of the expected type with a body is relayed.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  const f = checkExportFormat(new URL(req.url).searchParams);
  const format = f.ok ? f.value : "csv";
  return callUpstream({
    path: `/api/scans/${encodeURIComponent(id)}/export?format=${format}`,
    timeoutMs: 55_000,
    precheck: () =>
      !SCAN_ID.test(id)
        ? Response.json({ error: "invalid_id" }, { status: 400 })
        : f.ok
          ? null
          : Response.json({ error: f.error }, { status: 400 }),
    raw: {
      contentTypes: format === "csv" ? ["text/csv"] : ["application/json"],
      passHeaders: ["Content-Disposition", "X-Attribution"],
    },
  });
}
