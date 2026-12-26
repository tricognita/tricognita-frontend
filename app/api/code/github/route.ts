import { callUpstream } from "@/lib/bff-upstream";
import { isGitHubOverview } from "@/lib/api/code-github";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** GET /api/code/github: the connection, its installations and the merge policy of the session's tenant. */
export async function GET(): Promise<Response> {
  return callUpstream({ path: "/api/code/github", validate: (b) => (isGitHubOverview(b) ? null : "incomplete answer") });
}
