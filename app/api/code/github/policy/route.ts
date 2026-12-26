import { githubChange } from "@/lib/code-github-bff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** PUT /api/code/github/policy: what blocks a merge. Based on a version, so two changes cannot overwrite each other. */
export async function PUT(req: Request): Promise<Response> {
  return githubChange("/api/code/github/policy", "PUT", req);
}
