import { getFindingTicket } from "../../handlers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/findings/{id}/ticket: linked Jira or ServiceNow ticket(s) for one finding.
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return getFindingTicket((await ctx.params).id);
}
