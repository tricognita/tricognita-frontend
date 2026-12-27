import { githubChange } from "@/lib/code-github-bff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** POST /api/code/github/connect/complete: binds the installation, after GitHub proved that the person administers it. */
export async function POST(req: Request): Promise<Response> {
  return githubChange("/api/code/github/connect/complete", "POST", req);
}
