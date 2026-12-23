import { getFinding } from "../handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/findings/{id}
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return getFinding((await ctx.params).id);
}
