import { callUpstream } from "@/lib/bff-upstream";
import { isSessionId } from "@/lib/api/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** DELETE /api/sessions/{id}: ends one of the signed-in person's own sessions. */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  return callUpstream({
    path: `/api/sessions/${encodeURIComponent(id)}`,
    method: "DELETE",
    precheck: () => (isSessionId(id) ? null : Response.json({ error: "invalid_id" }, { status: 400 })),
  });
}
