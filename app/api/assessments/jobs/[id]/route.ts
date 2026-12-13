import { callUpstream } from "@/lib/bff-upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const ID = /^[0-9a-f]{32}$/;

/**
 * GET /api/assessments/jobs/{id}: progress of a verification started with {"async": true} (AUD-22).
 * The Go API scopes the job to the session's tenant; another tenant's id answers 404.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  return callUpstream({
    path: `/api/assessments/jobs/${encodeURIComponent(id)}`,
    method: "GET",
    timeoutMs: 10_000,
    precheck: () => (ID.test(id) ? null : Response.json({ error: "job_id_required" }, { status: 400 })),
    validate: (b) => (isObj(b) && typeof b.job_id === "string" && typeof b.state === "string" ? null : "missing job state"),
  });
}
