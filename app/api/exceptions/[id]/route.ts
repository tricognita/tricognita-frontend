import { revokeException } from "../handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// DELETE /api/exceptions/{id}: revoke.
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return revokeException((await ctx.params).id);
}
