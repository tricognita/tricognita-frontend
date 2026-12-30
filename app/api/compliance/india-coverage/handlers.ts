import { callUpstream, defaultUpstreamDeps, type UpstreamDeps } from "@/lib/bff-upstream";
import { toIndiaCoverage } from "@/lib/api/compliance";

/**
 * GET /api/compliance/india-coverage: reference RBI / DPDP check-mapping counts only
 * (never a compliance score or certification claim).
 */
export function getIndiaCoverageRoute(deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  return callUpstream(
    {
      path: "/api/compliance/india-coverage",
      method: "GET",
      timeoutMs: 10_000,
      validate: (body) => (toIndiaCoverage(body) ? null : "unexpected india-coverage shape"),
    },
    deps,
  );
}
