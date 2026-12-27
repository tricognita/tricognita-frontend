import { githubChange, installationCheck } from "@/lib/code-github-bff";
import { isCodeScan } from "@/lib/api/code-scans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** POST /api/code/github/installations/{id}/runners: checks the self-hosted runners and stores the result as a scan. */
export async function POST(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  return githubChange(`/api/code/github/installations/${encodeURIComponent(id)}/runners`, "POST", undefined, {
    precheck: installationCheck(id),
    validate: (b) => (isCodeScan(b) ? null : "missing scan"),
  });
}
