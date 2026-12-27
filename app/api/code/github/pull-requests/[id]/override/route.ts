import { githubChange } from "@/lib/code-github-bff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** POST /api/code/github/pull-requests/{id}/override: lets one checked commit through, with a reason. */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  return githubChange(`/api/code/github/pull-requests/${encodeURIComponent(id)}/override`, "POST", req);
}
