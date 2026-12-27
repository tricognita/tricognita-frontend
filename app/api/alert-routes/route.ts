import { callUpstream } from "@/lib/bff-upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

// Alert routes. The old handlers answered `{ routes: [] }` whenever the API was
// unreachable or refused, which presented an outage as "no routes configured".
// Every answer here is the Go API's.

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const ALLOWED = ["name", "route_type", "min_severity", "config"] as const;
const MAX_BODY_BYTES = 12 * 1024;
const MAX_CONFIG_BYTES = 8 * 1024;

/** A delivery URL is a credential in practice: the browser receives the host only. */
function maskDestination(config: unknown): string {
  if (!isObj(config)) return "";
  const raw = config.url ?? config.webhook_url ?? config.base_url ?? config.dce_endpoint;
  if (typeof raw !== "string" || raw === "") return "";
  try {
    return `${new URL(raw).host}/…`;
  } catch {
    return "(unreadable destination)";
  }
}

export async function GET(): Promise<Response> {
  return callUpstream({
    path: "/api/alert-routes",
    validate: (b) => (isObj(b) && Array.isArray(b.routes) ? null : "missing routes list"),
    transform: (b) => {
      const routes = (b as { routes: Array<Record<string, unknown>> }).routes.map((r) => {
        const { config, ...rest } = r;
        const safeMeta: Record<string, unknown> = {
          destination: maskDestination(config),
        };
        if (r.route_type === "jira" && isObj(config) && typeof config.assignee_map === "string" && config.assignee_map !== "") {
          safeMeta.assignee_map_saved = true;
        }
        if (r.route_type === "servicenow" && isObj(config) && typeof config.assign_by_email === "boolean") {
          safeMeta.assign_by_email = config.assign_by_email;
        }
        return { ...rest, ...safeMeta };
      });
      return { routes };
    },
  });
}

export async function POST(req: Request): Promise<Response> {
  const raw = await req.text();
  let body = raw;
  let bad: Response | null = null;
  let configBytes = 0;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isObj(parsed)) throw new Error("not an object");
    const clean: Record<string, unknown> = {};
    for (const k of ALLOWED) if (parsed[k] !== undefined) clean[k] = parsed[k];
    configBytes = Buffer.byteLength(JSON.stringify(clean.config ?? {}));
    body = JSON.stringify(clean);
  } catch {
    bad = Response.json({ error: "invalid_json", message: "The request body must be a JSON object." }, { status: 400 });
  }
  return callUpstream({
    path: "/api/alert-routes",
    method: "POST",
    contentType: "application/json",
    body,
    precheck: () =>
      bad ??
      (Buffer.byteLength(raw) > MAX_BODY_BYTES || configBytes > MAX_CONFIG_BYTES
        ? Response.json({ error: "payload_too_large" }, { status: 413 })
        : null),
    validate: (b) => (isObj(b) && typeof b.id === "string" && b.id !== "" ? null : "missing route id"),
  });
}
