import { explainFinding } from "../../handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// POST /api/findings/{id}/explain: evidence-grounded explanation of one finding.
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return explainFinding(req, (await ctx.params).id);
}
