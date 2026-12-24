import { updateOwnership } from "../../handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// PUT /api/findings/{id}/ownership: owner, due date and note.
export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return updateOwnership(req, (await ctx.params).id);
}
