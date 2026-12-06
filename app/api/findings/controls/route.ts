import { callUpstream } from "@/lib/bff-upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 20;

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** GET /api/findings/controls: the tenant's open findings, derived by the Go API from control results (AUD-20). */
export async function GET(): Promise<Response> {
  return callUpstream({
    path: "/api/findings/controls",
    timeoutMs: 15_000,
    validate: (b) => (isObj(b) && Array.isArray(b.findings) ? null : "missing findings list"),
  });
}
