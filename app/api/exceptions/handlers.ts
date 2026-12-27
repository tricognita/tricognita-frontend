import { callUpstream, defaultUpstreamDeps, type UpstreamDeps } from "@/lib/bff-upstream";
import { roleMayCallApi } from "@/lib/api-authz";
import { canDo } from "@/lib/rbac";
import type { Role } from "@/lib/auth";

/**
 * BFF for risk exceptions (ADR-002). Handlers live here, not in route.ts, so they can be tested with injected
 * dependencies; the route files only bind them to HTTP methods.
 *
 * Roles: reading is the edge's read policy for /api/exceptions (everyone who can read controls); create, approve
 * and revoke are manageExceptions (ADMIN, SECOPS, SOC_LEAD). The Go API enforces the same roles and also refuses
 * self-approval, an unknown control and an expiry beyond 180 days; those answers are passed through unchanged.
 */

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{16,128}$/;
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const MAX_BODY = 64 * 1024;

const validException = (b: unknown): string | null =>
  isObj(b) && typeof b.id === "string" && b.id !== "" && typeof b.state === "string" ? null : "the exception was not confirmed";

const err = (status: number, error: string, message: string) => Response.json({ error, message }, { status });

/** 401 without a session, 403 for a role the edge policy or manageExceptions refuses; otherwise null. */
async function gate(method: string, deps: UpstreamDeps) {
  const session = await deps.getSession();
  if (!session) return { refused: Response.json({ error: "authentication_required" }, { status: 401 }), deps };
  const write = method !== "GET";
  if (!roleMayCallApi(session.role, "/api/exceptions", method) || (write && !canDo(session.role as Role, "manageExceptions"))) {
    return { refused: err(403, "forbidden", write ? "your role cannot manage exceptions" : "your role cannot read exceptions"), deps };
  }
  // The session is resolved once; callUpstream reuses it.
  return { refused: null, deps: { ...deps, getSession: async () => session } };
}

/** Runs the upstream call and carries the API's Idempotent-Replayed header back to the browser. */
async function relay(call: Parameters<typeof callUpstream>[0], deps: UpstreamDeps): Promise<Response> {
  let replayed = false;
  const res = await callUpstream(call, {
    ...deps,
    fetch: async (url, init) => {
      const up = await deps.fetch(url, init);
      if (up.headers.get("Idempotent-Replayed") === "true") replayed = true;
      return up;
    },
  });
  if (!replayed) return res;
  const out = new Response(res.body, res);
  out.headers.set("Idempotent-Replayed", "true");
  return out;
}

export async function listExceptions(_req: Request, deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const g = await gate("GET", deps);
  if (g.refused) return g.refused;
  return relay(
    { path: "/api/exceptions", validate: (b) => (Array.isArray(b) ? null : "missing exceptions list") },
    g.deps,
  );
}

export async function createException(req: Request, deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const g = await gate("POST", deps);
  if (g.refused) return g.refused;

  const key = req.headers.get("Idempotency-Key") ?? "";
  if (!IDEMPOTENCY_KEY.test(key)) {
    return err(400, "invalid_request", "Idempotency-Key header required (16-128 of A-Z a-z 0-9 _ -).");
  }
  const raw = await req.text();
  if (raw.length > MAX_BODY) return err(413, "payload_too_large", "The request is too large.");
  let body: string;
  try {
    const p: unknown = JSON.parse(raw);
    if (!isObj(p) || typeof p.controlId !== "string" || typeof p.reason !== "string" || typeof p.expiresAt !== "string") throw new Error("shape");
    const resourceIds = p.resourceIds ?? [];
    if (!Array.isArray(resourceIds) || !resourceIds.every((r) => typeof r === "string")) throw new Error("shape");
    // Only these four fields travel; nothing else the browser sent reaches the API.
    body = JSON.stringify({ controlId: p.controlId, resourceIds, reason: p.reason, expiresAt: p.expiresAt });
  } catch {
    return err(400, "invalid_request", "Send {controlId, resourceIds?, reason, expiresAt}.");
  }
  return relay(
    { path: "/api/exceptions", method: "POST", contentType: "application/json", body, headers: { "Idempotency-Key": key }, validate: validException },
    g.deps,
  );
}

async function transition(method: "POST" | "DELETE", id: string, suffix: string, deps: UpstreamDeps): Promise<Response> {
  const g = await gate(method, deps);
  if (g.refused) return g.refused;
  if (!UUID.test(id)) return err(404, "not_found", "exception not found");
  return relay(
    { path: `/api/exceptions/${id.toLowerCase()}${suffix}`, method, validate: validException },
    g.deps,
  );
}

export const approveException = (id: string, deps: UpstreamDeps = defaultUpstreamDeps) => transition("POST", id, "/approve", deps);
export const revokeException = (id: string, deps: UpstreamDeps = defaultUpstreamDeps) => transition("DELETE", id, "", deps);
