import { githubChange } from "@/lib/code-github-bff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** POST /api/code/github/connect: the address where an administrator installs the app. */
export async function POST(): Promise<Response> {
  return githubChange("/api/code/github/connect", "POST");
}
