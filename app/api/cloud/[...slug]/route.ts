import { callUpstream } from "@/lib/bff-upstream";
import { isChangeWhoPath, validateChangeWho } from "@/lib/api/change-attribution";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Read-only cloud views, plus runtime event intake. Only these exact paths exist; anything else is 404 here and denied
// at the edge (lib/api-authz.ts lists the same paths).
const EXPORT = "package-vulnerabilities/export"; // a CSV file, relayed untouched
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

export async function GET(req: Request, context: Context): Promise<Response> {
  const path = (await context.params).slug.join("/");
  const isWho = isChangeWhoPath(path);
  return callUpstream({
    path: `/api/cloud/${path}${new URL(req.url).search}`,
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
