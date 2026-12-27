import { callUpstream, defaultUpstreamDeps, type UpstreamDeps } from "@/lib/bff-upstream";
import { roleMayCallApi } from "@/lib/api-authz";
import { validateThreatContext } from "@/lib/api/threat-context";
import {
  THREAT_SETTINGS_PATH,
  planDetectionGet,
  planDetectionsList,
  planDetectionStatusUpdate,
  planThreatSettingsUpdate,
  validateDetection,
  validateDetectionDetail,
  validateDetectionsPage,
  validateThreatSettings,
} from "@/lib/api/threats";

/**
 * BFF handlers for threat detections and retention settings (API/threat_api.go).
 * CSRF Origin verification runs at the edge in middleware.ts for every non-GET request.
 * Session checks, role checks, body size caps and response shape checks run here as well.
 */

const STATUS_MAX_BODY = 4 * 1024;
const SETTINGS_MAX_BODY = 2 * 1024;

const refuse = (status: number, message: string) =>
  Response.json({ error: status === 404 ? "not_found" : "invalid_request", message }, { status });

function validateDetectionDetailWithContext(body: unknown): string | null {
  const baseErr = validateDetectionDetail(body);
  if (baseErr) return baseErr;
  const obj = body as Record<string, unknown>;
  if (obj.context !== undefined) {
    return validateThreatContext(obj.context);
  }
  return null;
}

export async function listDetections(req: Request, deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });
  const plan = planDetectionsList(req.url);
  if (!plan.ok) return refuse(plan.status, plan.message);
  return callUpstream(
    { path: plan.path, validate: validateDetectionsPage },
    { ...deps, getSession: async () => session },
  );
}

export async function getDetection(id: string, deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });
  const plan = planDetectionGet(id);
  if (!plan.ok) return refuse(plan.status, plan.message);
  return callUpstream(
    { path: plan.path, validate: validateDetectionDetailWithContext },
    { ...deps, getSession: async () => session },
  );
}

export async function updateDetectionStatus(
  req: Request,
  id: string,
  deps: UpstreamDeps = defaultUpstreamDeps,
): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });
  const plan = planDetectionStatusUpdate(id, null);
  const authPath = plan.ok ? plan.path : `/api/threats/detections/${encodeURIComponent(id)}`;
  if (!roleMayCallApi(session.role, authPath, "PATCH")) {
    return Response.json({ error: "forbidden", message: "your role cannot change detection status" }, { status: 403 });
  }
  const raw = await req.text();
  if (Buffer.byteLength(raw) > STATUS_MAX_BODY) {
    return Response.json({ error: "payload_too_large", message: "The request is too large." }, { status: 413 });
  }
  let input: unknown = null;
  try {
    input = JSON.parse(raw);
  } catch {
    // Not JSON: the planner refuses it with 400.
  }
  const checked = planDetectionStatusUpdate(id, input);
  if (!checked.ok) return refuse(checked.status, checked.message);
  return callUpstream(
    {
      path: checked.path,
      method: "PATCH",
      contentType: "application/json",
      body: checked.body,
      validate: validateDetection,
    },
    { ...deps, getSession: async () => session },
  );
}

export async function getThreatSettings(deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });
  return callUpstream(
    { path: THREAT_SETTINGS_PATH, validate: validateThreatSettings },
    { ...deps, getSession: async () => session },
  );
}

export async function updateThreatSettings(req: Request, deps: UpstreamDeps = defaultUpstreamDeps): Promise<Response> {
  const session = await deps.getSession();
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });
  if (!roleMayCallApi(session.role, THREAT_SETTINGS_PATH, "PUT")) {
    return Response.json({ error: "forbidden", message: "only an administrator can change event retention" }, { status: 403 });
  }
  const raw = await req.text();
  if (Buffer.byteLength(raw) > SETTINGS_MAX_BODY) {
    return Response.json({ error: "payload_too_large", message: "The request is too large." }, { status: 413 });
  }
  let input: unknown = null;
  try {
    input = JSON.parse(raw);
  } catch {
    // Not JSON: the planner refuses it with 400.
  }
  const checked = planThreatSettingsUpdate(input);
  if (!checked.ok) return refuse(checked.status, checked.message);
  return callUpstream(
    {
      path: checked.path,
      method: "PUT",
      contentType: "application/json",
      body: checked.body,
      validate: validateThreatSettings,
    },
    { ...deps, getSession: async () => session },
  );
}
