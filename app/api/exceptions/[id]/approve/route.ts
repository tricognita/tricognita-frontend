import { approveException } from "../../handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/exceptions/{id}/approve: a manager other than the requester approves a PENDING exception.
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return approveException((await ctx.params).id);
}
