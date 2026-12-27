import { callUpstream } from "@/lib/bff-upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** GET /api/aws/attack-paths: the attack paths of the session's tenant. */
export async function GET(): Promise<Response> {
  return callUpstream({
    path: "/api/aws/attack-paths",
    validate: (b) => (isObj(b) && Array.isArray(b.paths) ? null : "missing attack-paths"),
  });
}
