import { callUpstream } from "@/lib/bff-upstream";
import { isChangeWhoPath, validateChangeWho } from "@/lib/api/change-attribution";
import { ENGINE_COVERAGE_PATH, planEngineCoverageRequest, validateEngineCoverage } from "@/lib/api/engine-coverage";
import { PROBLEMS_PATH, planProblemsRequest, validateProblems } from "@/lib/api/problems";
import { isVulnerabilityFixPath, planVulnerabilityFixRequest, validateVulnerabilityFix } from "@/lib/api/vulnerability-fix";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Read-only cloud views, plus runtime event intake. Only these exact paths exist; anything else is 404 here and denied
// at the edge (lib/api-authz.ts lists the same paths).
const EXPORT = "package-vulnerabilities/export"; // a CSV file, relayed untouched
const ENGINE_COVERAGE = "engine-coverage";
const PROBLEMS = "problems";
const GET_PATHS = new Set([
  "graph",
  "attack-paths",
  "ciem",
  "cwpp",
  "kspm",
  "dspm",
  "vulnerabilities",
  "threats",
  "cdr",
  "cnapp/summary",
  ENGINE_COVERAGE,
  PROBLEMS,
  "inventory/snapshots",
  "inventory/at",
  "inventory/changes",
  "package-vulnerabilities",
  "containers",
  EXPORT,
]);
const CONTAINER_IMAGE = /^containers\/[0-9a-f]{32}$/;
const POST_PATHS = new Set(["cdr/events"]);

type Context = { params: Promise<{ slug: string[] }> };

const notFound = () => Response.json({ error: "not_found" }, { status: 404 });
const badRequest = (message: string) => Response.json({ error: "invalid_request", message }, { status: 400 });

export async function GET(req: Request, context: Context): Promise<Response> {
  const path = (await context.params).slug.join("/");
  const search = new URL(req.url).search;
  const isWho = isChangeWhoPath(path);
  const isCov = path === ENGINE_COVERAGE;
  const isVulnFix = isVulnerabilityFixPath(path);

  if (isCov) {
    const plan = planEngineCoverageRequest(search);
    return callUpstream({
      path: plan.ok ? plan.path : ENGINE_COVERAGE_PATH,
      precheck: () => (plan.ok ? null : badRequest(plan.message)),
      timeoutMs: 15_000,
      validate: validateEngineCoverage,
    });
  }

  if (path === PROBLEMS) {
    const plan = planProblemsRequest(search);
    return callUpstream({
      path: plan.ok ? plan.path : PROBLEMS_PATH,
      precheck: () => (plan.ok ? null : badRequest(plan.message)),
      timeoutMs: 15_000,
      validate: validateProblems,
    });
  }

  if (isVulnFix) {
    const plan = planVulnerabilityFixRequest(path, search);
    return callUpstream({
      path: plan.ok ? plan.path : `/api/cloud/${path}`,
      precheck: () => (plan.ok ? null : plan.status === 404 ? notFound() : badRequest(plan.message)),
      timeoutMs: 15_000,
      validate: validateVulnerabilityFix,
    });
  }

  return callUpstream({
    path: `/api/cloud/${path}${search}`,
    precheck: () => (GET_PATHS.has(path) || CONTAINER_IMAGE.test(path) || isWho ? null : notFound()),
    timeoutMs: 15_000,
    validate: isWho ? validateChangeWho : undefined,
    raw: path === EXPORT ? { contentTypes: ["text/csv"], passHeaders: ["content-disposition"] } : undefined,
  });
}

export async function POST(req: Request, context: Context): Promise<Response> {
  const path = (await context.params).slug.join("/");
  if (!POST_PATHS.has(path)) return notFound(); // before the body is read
  return callUpstream({
    path: `/api/cloud/${path}`,
    method: "POST",
    contentType: "application/json",
    body: await req.text(),
    timeoutMs: 15_000,
  });
}
