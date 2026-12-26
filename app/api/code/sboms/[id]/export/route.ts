import { callUpstream } from "@/lib/bff-upstream";
import { SCAN_ID } from "@/lib/api/code-scans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/code/sboms/{id}/export?format=cyclonedx|spdx: the document as a file. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  const format = new URL(req.url).searchParams.get("format") === "spdx" ? "spdx" : "cyclonedx";
  return callUpstream({
    path: `/api/code/sboms/${encodeURIComponent(id)}/export?format=${format}`,
    timeoutMs: 30_000,
    precheck: () => (SCAN_ID.test(id) ? null : Response.json({ error: "invalid_id" }, { status: 400 })),
    raw: { contentTypes: ["application/vnd.cyclonedx+json", "application/spdx+json"], passHeaders: ["content-disposition"] },
  });
}
