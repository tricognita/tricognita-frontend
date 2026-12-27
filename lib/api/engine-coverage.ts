import { ApiError, apiGet } from "./client";

/**
 * Engine and result-source coverage:
 *   GET /api/cloud/engine-coverage[?connection_id=<uuid>]
 *
 * Mirrors API/engine_coverage.go. Shows only what the API recorded: never
 * estimates, never treats not_run, not_subscribed, not_assessed, partial,
 * unknown or out-of-date states as working or safe, and treats all cloud text
 * as plain text.
 */

export const ENGINE_COVERAGE_PATH = "/api/cloud/engine-coverage";
export const ENGINE_COVERAGE_STALE_MS = 7 * 24 * 60 * 60 * 1000;

export const ENGINE_COV_STATES = [
  "assessed",
  "partial",
  "not_assessed",
  "not_subscribed",
  "not_run",
  "not_applicable",
] as const;
export type EngineCovState = (typeof ENGINE_COV_STATES)[number];

export interface EngineSourceCoverage {
  source: string;
  scope: "connection" | "organisation";
  state: string;
  last_good_run: string | null;
  latest_attempt_at?: string | null;
  latest_attempt_state?: string;
  controls_assessed: number | null;
  resources_assessed: number | null;
  regions_assessed?: number | null;
  not_assessed: number;
  not_assessed_reasons: Record<string, number>;
  note?: string;
}

export interface ConnectionCoverage {
  connection_id: string;
  label: string;
  provider: string;
  ref: string;
  enabled: boolean;
  sources: EngineSourceCoverage[];
}

export interface EngineCoverageResponse {
  connections: ConnectionCoverage[];
  truncated?: boolean;
  organisation_sources: EngineSourceCoverage[];
}

export type CoverageBadgeIntent = "success" | "warning" | "danger" | "neutral";

export interface CoverageStateDisplay {
  label: string;
  intent: CoverageBadgeIntent;
  outOfDate: boolean;
}

type Wire = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isObj = (v: unknown): v is Wire => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isOptStr = (v: unknown): boolean => v === undefined || isStr(v);
const isNullableStr = (v: unknown): boolean => v === null || isStr(v);
const isOptNullableStr = (v: unknown): boolean => v === undefined || v === null || isStr(v);
const isNonNegInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const isNullableNonNegInt = (v: unknown): boolean => v === null || isNonNegInt(v);
const isOptNullableNonNegInt = (v: unknown): boolean => v === undefined || v === null || isNonNegInt(v);

function validateReasonMap(m: unknown): boolean {
  if (!isObj(m)) return false;
  return Object.entries(m).every(([k, v]) => k !== "" && isNonNegInt(v));
}

function validateSource(s: unknown): string | null {
  if (!isObj(s)) return "malformed source";
  if (!isStr(s.source) || s.source === "") return "missing source name";
  if (s.scope !== "connection" && s.scope !== "organisation") return "malformed scope";
  if (!isStr(s.state) || s.state === "") return "missing state";
  if (!isNullableStr(s.last_good_run)) return "malformed last_good_run";
  if (!isOptNullableStr(s.latest_attempt_at)) return "malformed latest_attempt_at";
  if (!isOptStr(s.latest_attempt_state)) return "malformed latest_attempt_state";
  if (!isNullableNonNegInt(s.controls_assessed)) return "malformed controls_assessed";
  if (!isNullableNonNegInt(s.resources_assessed)) return "malformed resources_assessed";
  if (!isOptNullableNonNegInt(s.regions_assessed)) return "malformed regions_assessed";
  if (!isNonNegInt(s.not_assessed)) return "malformed not_assessed";
  if (!validateReasonMap(s.not_assessed_reasons)) return "malformed not_assessed_reasons";
  if (!isOptStr(s.note)) return "malformed note";
  return null;
}

function validateConnection(c: unknown): string | null {
  if (!isObj(c)) return "malformed connection";
  if (![c.connection_id, c.label, c.provider, c.ref].every(isStr) || c.connection_id === "") {
    return "malformed connection";
  }
  if (typeof c.enabled !== "boolean") return "malformed connection enabled flag";
  if (!Array.isArray(c.sources)) return "missing connection sources";
  for (const s of c.sources) {
    const err = validateSource(s);
    if (err) return err;
  }
  return null;
}

/** Validates GET /api/cloud/engine-coverage. Returns an error string or null. */
export function validateEngineCoverage(body: unknown): string | null {
  if (!isObj(body)) return "not an object";
  if (!Array.isArray(body.connections)) return "missing connections array";
  for (const c of body.connections) {
    const err = validateConnection(c);
    if (err) return err;
  }
  if (body.truncated !== undefined && typeof body.truncated !== "boolean") return "malformed truncated flag";
  if (!Array.isArray(body.organisation_sources)) return "missing organisation_sources array";
  for (const s of body.organisation_sources) {
    const err = validateSource(s);
    if (err) return err;
  }
  return null;
}

export type EngineCoveragePlan =
  | { ok: true; path: string }
  | { ok: false; status: number; message: string };

/** Keeps only the optional connection_id UUID filter, matching API/engine_coverage.go. */
export function planEngineCoverageRequest(search: string): EngineCoveragePlan {
  const params = new URLSearchParams(search);
  const raw = params.get("connection_id")?.trim() ?? "";
  if (raw === "") return { ok: true, path: ENGINE_COVERAGE_PATH };
  if (!UUID.test(raw)) {
    return { ok: false, status: 400, message: "connection_id must be a uuid" };
  }
  return { ok: true, path: `${ENGINE_COVERAGE_PATH}?${new URLSearchParams({ connection_id: raw.toLowerCase() }).toString()}` };
}

export function engineCoveragePath(connectionId?: string | null): string {
  const id = connectionId?.trim() ?? "";
  if (!id) return ENGINE_COVERAGE_PATH;
  return `${ENGINE_COVERAGE_PATH}?${new URLSearchParams({ connection_id: id }).toString()}`;
}

export async function fetchEngineCoverage(path: string): Promise<EngineCoverageResponse> {
  const body = await apiGet<unknown>(path, "engine coverage");
  const problem = validateEngineCoverage(body);
  if (problem) throw new ApiError(502, `engine coverage: incomplete answer (${problem})`);
  return body as EngineCoverageResponse;
}

const SOURCE_LABELS: Record<string, string> = {
  native_engine: "Built-in AWS engine",
  prowler: "Prowler",
  imported_inspector: "Amazon Inspector",
  imported_guardduty: "Amazon GuardDuty",
  imported_macie: "Amazon Macie",
  kubernetes_scan: "Kubernetes checks",
  cloudtrail_events: "CloudTrail events",
  code_scan: "Code scans",
};

export function engineSourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? (source.replaceAll("_", " ") || "Unknown source");
}

const ATTEMPT_OK = new Set(["completed", "complete"]);

/** True when a source's last good run is older than 7 days or a newer attempt did not complete. */
export function isCoverageOutOfDate(src: Pick<EngineSourceCoverage, "state" | "last_good_run" | "latest_attempt_at" | "latest_attempt_state">, nowMs = Date.now()): boolean {
  if (src.state !== "assessed" && src.state !== "partial") return false;
  const goodMs = src.last_good_run ? Date.parse(src.last_good_run) : Number.NaN;
  if (src.last_good_run && !Number.isNaN(goodMs) && nowMs - goodMs > ENGINE_COVERAGE_STALE_MS) {
    return true;
  }
  const attemptMs = src.latest_attempt_at ? Date.parse(src.latest_attempt_at) : Number.NaN;
  if (!Number.isNaN(attemptMs) && !Number.isNaN(goodMs) && attemptMs > goodMs) {
    const attemptState = (src.latest_attempt_state ?? "").toLowerCase();
    if (attemptState === "" || !ATTEMPT_OK.has(attemptState)) return true;
  }
  return false;
}

/**
 * Plain-word state and badge intent. Only a fresh, fully assessed source uses
 * "success" (green). Not run, not set up, out of date, partial, failed and
 * unknown states never render green.
 */
export function engineCoverageStateDisplay(
  src: Pick<EngineSourceCoverage, "state" | "last_good_run" | "latest_attempt_at" | "latest_attempt_state">,
  nowMs = Date.now(),
): CoverageStateDisplay {
  const outOfDate = isCoverageOutOfDate(src, nowMs);
  switch (src.state) {
    case "assessed":
      return outOfDate
        ? { label: "Out of date", intent: "warning", outOfDate: true }
        : { label: "Working", intent: "success", outOfDate: false };
    case "partial":
      return {
        label: outOfDate ? "Partly checked · out of date" : "Partly checked",
        intent: "warning",
        outOfDate,
      };
    case "not_assessed":
      return { label: "Could not check", intent: "danger", outOfDate: false };
    case "not_subscribed":
      return { label: "Not set up", intent: "warning", outOfDate: false };
    case "not_run":
      return { label: "Not run", intent: "neutral", outOfDate: false };
    case "not_applicable":
      return { label: "Does not apply", intent: "neutral", outOfDate: false };
    default:
      return { label: src.state ? `Unknown (${src.state})` : "Unknown", intent: "warning", outOfDate: false };
  }
}

const REASON_LABELS: Record<string, string> = {
  not_applicable_provider: "Does not apply to this cloud provider",
  aws_only: "Only applies to AWS connections",
  no_completed_run: "No run has completed yet",
  not_subscribed: "Not turned on",
  not_assessed: "Could not be checked",
  unsupported_resource_type: "Unsupported resource type",
  access_denied: "Access denied",
  error: "Error",
  manual: "Needs manual check",
  muted: "Muted",
  unknown: "Unknown reason",
};

/** Plain-English text for a reason key from not_assessed_reasons. Never hides unknown text. */
export function engineCoverageReasonLabel(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return "Unknown reason";
  return REASON_LABELS[trimmed.toLowerCase()] ?? trimmed;
}

/** Sorts reason entries by count descending, then label ascending. */
export function sortedCoverageReasons(reasons: Record<string, number>): Array<{ key: string; label: string; count: number }> {
  return Object.entries(reasons)
    .map(([key, count]) => ({ key, label: engineCoverageReasonLabel(key), count }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.label.localeCompare(b.label)));
}

/** Short plain-English count summary for a source row (never fabricates 0 when null). */
export function coverageCountsSummary(src: EngineSourceCoverage): string {
  const parts: string[] = [];
  if (src.controls_assessed !== null) {
    parts.push(`${src.controls_assessed} ${src.controls_assessed === 1 ? "control" : "controls"}`);
  }
  if (src.resources_assessed !== null) {
    parts.push(`${src.resources_assessed} ${src.resources_assessed === 1 ? "resource" : "resources"}`);
  }
  if (src.regions_assessed !== undefined && src.regions_assessed !== null) {
    parts.push(`${src.regions_assessed} ${src.regions_assessed === 1 ? "region" : "regions"}`);
  }
  if (src.not_assessed > 0) {
    parts.push(`${src.not_assessed} not checked`);
  }
  return parts.join(" · ");
}
