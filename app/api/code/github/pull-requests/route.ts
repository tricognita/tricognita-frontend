import { callUpstream } from "@/lib/bff-upstream";
import { isObj } from "@/lib/api/code-scans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** GET /api/code/github/pull-requests: the newest pull request checks of the session's tenant. */
export async function GET(): Promise<Response> {
  return callUpstream({ path: "/api/code/github/pull-requests", validate: (b) => (isObj(b) && Array.isArray(b.pull_requests) ? null : "missing list") });
}
