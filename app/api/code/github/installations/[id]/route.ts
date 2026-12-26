import { githubChange, installationCheck } from "@/lib/code-github-bff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** DELETE /api/code/github/installations/{id}: stops checking the pull requests of this installation. */
export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  return githubChange(`/api/code/github/installations/${encodeURIComponent(id)}`, "DELETE", undefined, { precheck: installationCheck(id) });
}
