import { callUpstream } from "@/lib/bff-upstream";
import { upstreamValidators } from "@/lib/api/scans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

/**
 * GET /api/engines: the scanning engines, their versions and each provider's status. A provider is "not_validated"
 * until a real integration test has passed; the API decides that and it is relayed as given.
 */
export async function GET(): Promise<Response> {
  return callUpstream({
    path: "/api/engines",
    timeoutMs: 10_000,
    validate: upstreamValidators.engines,
  });
}
