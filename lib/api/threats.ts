import { ApiError, apiGet, apiSend } from "./client";
import { NotImplementedError } from "@/lib/data/types";
import type { ThreatContext } from "./threat-context";

/**
 * Threat detections API client, validators, and pure display helpers.
 * Mirrors API/threat_api.go:
 *   GET   /api/threats/detections
 *   GET   /api/threats/detections/{id}
 *   PATCH /api/threats/detections/{id}
 *   GET   /api/threats/settings
 *   PUT   /api/threats/settings
 *
 * Unknown or missing source state is never rendered as safe or "all clear".
 * Cloud strings arrive masked from the API and are always treated as plain text.
 */

export const THREAT_DETECTIONS_PATH = "/api/threats/detections";
export const THREAT_SETTINGS_PATH = "/api/threats/settings";

export const THREAT_STATUSES = ["open", "closed"] as const;
export type ThreatStatus = (typeof THREAT_STATUSES)[number];

export const THREAT_SEVERITIES = ["critical", "high", "medium", "low", "informational"] as const;
export type ThreatSeverity = (typeof THREAT_SEVERITIES)[number];

export const THREAT_SOURCES = ["cloudtrail", "guardduty"] as const;
export type ThreatSource = (typeof THREAT_SOURCES)[number];

export const THREAT_REASON_MAX = 500;
export const THREAT_SEARCH_MAX = 100;
export const THREAT_DEFAULT_LIMIT = 50;
export const THREAT_MAX_LIMIT = 200;
export const THREAT_RETENTION_MIN_DAYS = 7;
export const THREAT_RETENTION_MAX_DAYS = 365;

export const THREAT_SOURCE_LABEL: Record<string, string> = {
  cloudtrail: "CloudTrail",
  guardduty: "GuardDuty",
};

export interface ThreatSourceState {
  connection_id: string;
  source: string;
  region: string;
  state: string;
  reason?: string;
  last_event_at: string | null;
  last_collected_at: string;
}

export interface ThreatResourceLink {
  id: string;
  resource_type: string;
  name: string;
  region: string;
  state: string;
}

export interface ThreatDetection {
  id: string;
  connection_id: string;
  source: string;
  rule_id: string;
  rule_version: number;
  severity: string;
  title: string;
  principal: string;
  resources: string[];
  region: string;
  first_seen_at: string;
  last_seen_at: string;
  event_count: number;
  status: ThreatStatus;
  status_reason?: string;
  status_updated_by?: string;
  status_updated_at: string | null;
}

export interface ThreatEvent {
  id: string;
  event_id: string;
  source: string;
  event_time: string;
  event_name: string;
  event_source: string;
  region: string;
  principal: string;
  source_ip: string;
  user_agent: string;
  error_code?: string;
  resources: string[];
}

export interface ThreatDetectionsPage {
  detections: ThreatDetection[];
  next_cursor: string | null;
  counts: { open: number; closed: number };
  assessment_state: string;
  source_states: ThreatSourceState[];
}

export interface ThreatDetectionDetail {
  detection: ThreatDetection;
  events: ThreatEvent[];
  events_truncated: boolean;
  linked_principal: ThreatResourceLink | null;
  linked_resources: ThreatResourceLink[];
  links_truncated: boolean;
  assessment_state: string;
  source_states: ThreatSourceState[];
  context?: ThreatContext;
}

export interface ThreatSettings {
  retention_days: number;
  min_days: number;
  max_days: number;
  updated_at: string | null;
}

export interface ThreatFilters {
  status?: ThreatStatus | null;
  severity?: ThreatSeverity | null;
  source?: ThreatSource | null;
  q?: string;
  limit?: number;
}

// ── helpers & validation ───────────────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURSOR = /^[A-Za-z0-9_-]{1,512}$/;
const CTRL = /[\x00-\x1f\x7f]/;

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isOptStr = (v: unknown): boolean => v === undefined || isStr(v);
const isNullableStr = (v: unknown): boolean => v === null || isStr(v);
const isNonNegInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const isStrArray = (v: unknown): v is string[] => Array.isArray(v) && v.every(isStr);

export function isDetectionId(id: string): boolean {
  return UUID.test(id);
}

export function validateSourceState(s: unknown): string | null {
  if (!isObj(s)) return "malformed source state";
  if (![s.connection_id, s.source, s.region, s.state, s.last_collected_at].every(isStr)) return "malformed source state";
  if (!isOptStr(s.reason) || !isNullableStr(s.last_event_at)) return "malformed source state";
  return null;
}

export function validateResourceLink(l: unknown): string | null {
  if (!isObj(l)) return "malformed resource link";
  if (![l.id, l.resource_type, l.name, l.region, l.state].every(isStr)) return "malformed resource link";
  return null;
}

export function validateDetection(d: unknown): string | null {
  if (!isObj(d)) return "malformed detection";
  if (
    ![d.id, d.connection_id, d.source, d.rule_id, d.severity, d.title, d.principal, d.region, d.first_seen_at, d.last_seen_at].every(isStr) ||
    d.id === ""
  ) {
    return "malformed detection";
  }
  if (!isNonNegInt(d.rule_version) || !isNonNegInt(d.event_count)) return "malformed detection";
  if (!isStrArray(d.resources)) return "malformed detection";
  if (!(THREAT_STATUSES as readonly unknown[]).includes(d.status)) return "detection with unknown status";
  if (!isOptStr(d.status_reason) || !isOptStr(d.status_updated_by) || !isNullableStr(d.status_updated_at)) {
    return "malformed detection";
  }
  return null;
}

export function validateThreatEvent(e: unknown): string | null {
  if (!isObj(e)) return "malformed event";
  if (
    ![e.id, e.event_id, e.source, e.event_time, e.event_name, e.event_source, e.region, e.principal, e.source_ip, e.user_agent].every(isStr)
  ) {
    return "malformed event";
  }
  if (!isOptStr(e.error_code) || !isStrArray(e.resources)) return "malformed event";
  return null;
}

export function validateDetectionsPage(b: unknown): string | null {
  if (!isObj(b)) return "not an object";
  if (!Array.isArray(b.detections)) return "missing detections array";
  for (const d of b.detections) {
    const p = validateDetection(d);
    if (p) return p;
  }
  if (!(b.next_cursor === null || b.next_cursor === undefined || isStr(b.next_cursor))) return "malformed next_cursor";
  if (!isObj(b.counts) || !isNonNegInt(b.counts.open) || !isNonNegInt(b.counts.closed)) return "malformed counts";
  if (!isStr(b.assessment_state)) return "missing assessment_state";
  if (!Array.isArray(b.source_states)) return "missing source_states";
  for (const s of b.source_states) {
    const p = validateSourceState(s);
    if (p) return p;
  }
  return null;
}

export function validateDetectionDetail(b: unknown): string | null {
  if (!isObj(b)) return "not an object";
  const dp = validateDetection(b.detection);
  if (dp) return dp;
  if (!Array.isArray(b.events)) return "missing events array";
  for (const ev of b.events) {
    const p = validateThreatEvent(ev);
    if (p) return p;
  }
  if (typeof b.events_truncated !== "boolean" || typeof b.links_truncated !== "boolean") return "missing truncation flags";
  if (b.linked_principal !== null) {
    const p = validateResourceLink(b.linked_principal);
    if (p) return p;
  }
  if (!Array.isArray(b.linked_resources)) return "missing linked_resources";
  for (const l of b.linked_resources) {
    const p = validateResourceLink(l);
    if (p) return p;
  }
  if (!isStr(b.assessment_state)) return "missing assessment_state";
  if (!Array.isArray(b.source_states)) return "missing source_states";
  for (const s of b.source_states) {
    const p = validateSourceState(s);
    if (p) return p;
  }
  return null;
}

export function validateThreatSettings(b: unknown): string | null {
  if (!isObj(b)) return "not an object";
  if (!isNonNegInt(b.retention_days) || !isNonNegInt(b.min_days) || !isNonNegInt(b.max_days)) return "malformed retention settings";
  if (b.min_days < 1 || b.max_days < b.min_days || b.retention_days < b.min_days || b.retention_days > b.max_days) {
    return "retention settings out of range";
  }
  if (!isNullableStr(b.updated_at)) return "malformed updated_at";
  return null;
}

// ── BFF request planning ───────────────────────────────────────────────────

export type ThreatPlan = { ok: true; path: string; body?: string } | { ok: false; status: number; message: string };

export function planDetectionsList(url: string): ThreatPlan {
  const input = new URL(url).searchParams;
  const out = new URLSearchParams();
  const invalid = (message: string): ThreatPlan => ({ ok: false, status: 400, message });

  const status = input.get("status");
  if (status !== null && status !== "") {
    const s = status.toLowerCase();
    if (!(THREAT_STATUSES as readonly string[]).includes(s)) return invalid("status must be open or closed");
    out.set("status", s);
  }
  for (const raw of input.getAll("severity")) {
    const s = raw.toLowerCase().trim();
    if (s === "") continue;
    if (!(THREAT_SEVERITIES as readonly string[]).includes(s)) {
      return invalid("severity must be critical, high, medium, low or informational");
    }
    out.append("severity", s);
  }
  const source = input.get("source");
  if (source !== null && source !== "") {
    const s = source.toLowerCase();
    if (!(THREAT_SOURCES as readonly string[]).includes(s)) return invalid("source must be cloudtrail or guardduty");
    out.set("source", s);
  }
  const q = input.get("q");
  if (q !== null) {
    const t = q.trim();
    if (t.length > THREAT_SEARCH_MAX || CTRL.test(t)) return invalid(`q must be at most ${THREAT_SEARCH_MAX} characters`);
    if (t !== "") out.set("q", t);
  }
  const cursor = input.get("cursor");
  if (cursor !== null && cursor !== "") {
    if (!CURSOR.test(cursor)) return invalid("cursor is invalid");
    out.set("cursor", cursor);
  }
  const limit = input.get("limit");
  if (limit !== null && limit !== "") {
    if (!/^\d{1,3}$/.test(limit)) return invalid(`limit must be an integer from 1 to ${THREAT_MAX_LIMIT}`);
    const n = Number(limit);
    if (n < 1 || n > THREAT_MAX_LIMIT) return invalid(`limit must be an integer from 1 to ${THREAT_MAX_LIMIT}`);
    out.set("limit", String(n));
  }
  return { ok: true, path: `${THREAT_DETECTIONS_PATH}${out.size ? "?" + out.toString() : ""}` };
}

export function planDetectionGet(id: string): ThreatPlan {
  if (!isDetectionId(id)) return { ok: false, status: 404, message: "detection not found" };
  return { ok: true, path: `${THREAT_DETECTIONS_PATH}/${id.toLowerCase()}` };
}

export function planDetectionStatusUpdate(id: string, input: unknown): ThreatPlan {
  if (!isDetectionId(id)) return { ok: false, status: 404, message: "detection not found" };
  const invalid = (message: string): ThreatPlan => ({ ok: false, status: 400, message });
  if (!isObj(input)) return invalid("Send {status, reason}.");
  if (!isStr(input.status)) return invalid("invalid_status");
  const status = input.status.toLowerCase().trim();
  if (!(THREAT_STATUSES as readonly string[]).includes(status)) return invalid("invalid_status");
  if (!isStr(input.reason)) return invalid("invalid_reason");
  const reason = input.reason.trim();
  if (reason === "" || [...reason].length > THREAT_REASON_MAX || reason.includes("\0")) return invalid("invalid_reason");
  return {
    ok: true,
    path: `${THREAT_DETECTIONS_PATH}/${id.toLowerCase()}`,
    body: JSON.stringify({ status, reason }),
  };
}

export function planThreatSettingsUpdate(input: unknown): ThreatPlan {
  const invalid = (message: string): ThreatPlan => ({ ok: false, status: 400, message });
  if (!isObj(input)) return invalid(`Send {retention_days} from ${THREAT_RETENTION_MIN_DAYS} to ${THREAT_RETENTION_MAX_DAYS}.`);
  const days = input.retention_days;
  if (typeof days !== "number" || !Number.isInteger(days) || days < THREAT_RETENTION_MIN_DAYS || days > THREAT_RETENTION_MAX_DAYS) {
    return invalid(`retention_days must be a whole number from ${THREAT_RETENTION_MIN_DAYS} to ${THREAT_RETENTION_MAX_DAYS}.`);
  }
  return { ok: true, body: JSON.stringify({ retention_days: days }), path: THREAT_SETTINGS_PATH };
}

// ── browser fetchers ───────────────────────────────────────────────────────

export function detectionsPath(filters: ThreatFilters, cursor: string | null): string {
  const p = new URLSearchParams({ limit: String(filters.limit ?? THREAT_DEFAULT_LIMIT) });
  if (filters.status) p.set("status", filters.status);
  if (filters.severity) p.set("severity", filters.severity);
  if (filters.source) p.set("source", filters.source);
  const q = filters.q?.trim() ?? "";
  if (q) p.set("q", q);
  if (cursor) p.set("cursor", cursor);
  return `${THREAT_DETECTIONS_PATH}?${p.toString()}`;
}

export async function fetchDetectionsPage(path: string): Promise<ThreatDetectionsPage> {
  const body = await apiGet<unknown>(path, "threat detections");
  const problem = validateDetectionsPage(body);
  if (problem) throw new ApiError(502, `threat detections: incomplete answer (${problem})`);
  const page = body as ThreatDetectionsPage;
  return { ...page, next_cursor: page.next_cursor ?? null };
}

export async function fetchDetectionDetail(id: string): Promise<ThreatDetectionDetail | null> {
  let body: unknown;
  try {
    body = await apiGet<unknown>(`${THREAT_DETECTIONS_PATH}/${encodeURIComponent(id)}`, "threat detection");
  } catch (e) {
    if (e instanceof NotImplementedError) return null;
    throw e;
  }
  const problem = validateDetectionDetail(body);
  if (problem) throw new ApiError(502, `threat detection: incomplete answer (${problem})`);
  return body as ThreatDetectionDetail;
}

export async function changeDetectionStatus(id: string, status: ThreatStatus, reason: string): Promise<ThreatDetection> {
  const body = await apiSend<unknown>(
    "PATCH",
    `${THREAT_DETECTIONS_PATH}/${encodeURIComponent(id)}`,
    status === "closed" ? "close the detection" : "open the detection again",
    { status, reason: reason.trim() },
  );
  const problem = validateDetection(body);
  if (problem) throw new ApiError(502, `threat detection: incomplete answer (${problem})`);
  return body as ThreatDetection;
}

export async function fetchThreatSettings(): Promise<ThreatSettings> {
  const body = await apiGet<unknown>(THREAT_SETTINGS_PATH, "event retention settings");
  const problem = validateThreatSettings(body);
  if (problem) throw new ApiError(502, `event retention settings: incomplete answer (${problem})`);
  return body as ThreatSettings;
}

export async function saveThreatSettings(retentionDays: number): Promise<ThreatSettings> {
  const body = await apiSend<unknown>("PUT", THREAT_SETTINGS_PATH, "save event retention", { retention_days: retentionDays });
  const problem = validateThreatSettings(body);
  if (problem) throw new ApiError(502, `event retention settings: incomplete answer (${problem})`);
  return body as ThreatSettings;
}

// ── display helpers ────────────────────────────────────────────────────────

export function sourceLabel(source: string): string {
  return THREAT_SOURCE_LABEL[source.toLowerCase()] ?? (source || "Unknown source");
}

export function normalizeSeverity(severity: string): ThreatSeverity | "unknown" {
  const s = severity.toLowerCase();
  return (THREAT_SEVERITIES as readonly string[]).includes(s) ? (s as ThreatSeverity) : "unknown";
}

/**
 * Plain-English reason why a source/region was not read completely.
 * Never hides an unrecognised server reason and never reports it as safe.
 */
export function sourceReasonLabel(reason?: string): string {
  const raw = (reason ?? "").trim();
  if (!raw) return "No reason recorded";
  const r = raw.toLowerCase();
  if (r.includes("access_denied") || r.includes("access denied") || r.includes("unauthorized") || r.includes("forbidden") || r === "denied") {
    return "Access denied";
  }
  if (r.includes("too_many") || r.includes("too many") || r.includes("truncat") || r.includes("event_limit") || r.includes("limit_reached") || r.includes("capped") || r === "partial") {
    return "Too many events, so only the newest were read";
  }
  if (r.includes("not_enabled") || r.includes("not enabled") || r.includes("not_turned_on") || r.includes("not turned on") || r.includes("disabled") || r.includes("no_detector") || r === "off") {
    return "Not turned on";
  }
  if (r.includes("stopped_early") || r.includes("stopped early") || r.includes("cancel") || r.includes("timeout") || r.includes("timed_out") || r.includes("interrupt") || r.includes("deadline")) {
    return "Stopped early";
  }
  if (r === "unreadable_event") return "Some events could not be understood";
  if (r === "error" || r.includes("api_error") || r.includes("unavailable") || r.includes("failed") || r.includes("error")) {
    return "Error";
  }
  return raw;
}

/** True only when the API assessed sources and every reported source/region is assessed. */
export function allSourcesRead(assessmentState: string, states: ThreatSourceState[]): boolean {
  if (assessmentState !== "assessed" || states.length === 0) return false;
  return states.every((s) => s.state === "assessed");
}

export interface GroupedNotRead {
  reason: string;
  regions: ThreatSourceState[];
}

export interface GroupedSource {
  source: string;
  label: string;
  read: ThreatSourceState[];
  notRead: GroupedNotRead[];
}

export interface GroupedConnection {
  connectionId: string;
  sources: GroupedSource[];
}

/** Groups source states by connection, then source, then read vs not-read-by-reason. */
export function groupSourceStates(states: ThreatSourceState[]): GroupedConnection[] {
  const byConn = new Map<string, ThreatSourceState[]>();
  for (const s of states) {
    const list = byConn.get(s.connection_id) ?? [];
    list.push(s);
    byConn.set(s.connection_id, list);
  }
  const connIds = [...byConn.keys()].sort();
  return connIds.map((connectionId) => {
    const connStates = byConn.get(connectionId) ?? [];
    const bySource = new Map<string, ThreatSourceState[]>();
    for (const s of connStates) {
      const key = s.source.toLowerCase();
      const list = bySource.get(key) ?? [];
      list.push(s);
      bySource.set(key, list);
    }
    const sourceOrder = ["cloudtrail", "guardduty"];
    const sourceKeys = [...bySource.keys()].sort((a, b) => {
      const ia = sourceOrder.indexOf(a);
      const ib = sourceOrder.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    });
    const sources: GroupedSource[] = sourceKeys.map((src) => {
      const rows = [...(bySource.get(src) ?? [])].sort((a, b) => a.region.localeCompare(b.region));
      const read = rows.filter((r) => r.state === "assessed");
      const unreadMap = new Map<string, ThreatSourceState[]>();
      for (const r of rows.filter((x) => x.state !== "assessed")) {
        const reason = sourceReasonLabel(r.reason);
        const bucket = unreadMap.get(reason) ?? [];
        bucket.push(r);
        unreadMap.set(reason, bucket);
      }
      const notRead: GroupedNotRead[] = [...unreadMap.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([reason, regions]) => ({ reason, regions }));
      return { source: src, label: sourceLabel(src), read, notRead };
    });
    return { connectionId, sources };
  });
}

/** Concise plain-English summary of what was not read (empty string when everything was read). */
export function unreadSummaryText(states: ThreatSourceState[]): string {
  const unread = states.filter((s) => s.state !== "assessed");
  if (unread.length === 0) return "";
  const grouped = new Map<string, { source: string; reason: string; regions: string[] }>();
  for (const u of unread) {
    const src = sourceLabel(u.source);
    const reason = sourceReasonLabel(u.reason).toLowerCase();
    const key = `${src}|${reason}`;
    const entry = grouped.get(key) ?? { source: src, reason, regions: [] };
    entry.regions.push(u.region || "unknown region");
    grouped.set(key, entry);
  }
  return [...grouped.values()]
    .map((g) => `${g.source} in ${g.regions.sort().join(", ")} (${g.reason})`)
    .join("; ");
}

/**
 * Honest empty-list copy. "No detections in what was read" is returned ONLY
 * when every source and region was read; otherwise it explains what was not read.
 */
export function emptyDetectionsText(
  assessmentState: string,
  states: ThreatSourceState[],
  filtered: boolean,
): { title: string; description: string } {
  if (states.length === 0) {
    return {
      title: "No scan has read CloudTrail yet",
      description: filtered
        ? "No detections match your filters, and no scan has read CloudTrail or GuardDuty yet. This is not an all-clear."
        : "No scan has read CloudTrail or GuardDuty yet, so this is not an all-clear.",
    };
  }
  if (allSourcesRead(assessmentState, states)) {
    return {
      title: "No detections in what was read",
      description: filtered
        ? "No detections match your filters. Clear filters to see all detections."
        : "Changes and sign-ins are checked at every scan, not reads and not in real time.",
    };
  }
  const missing = unreadSummaryText(states);
  return {
    title: filtered ? "No detections match your filters" : "No detections reported yet",
    description: `Some sources or regions were not read: ${missing}. This is not an all-clear.`,
  };
}

export function linkedAssetHref(link: Pick<ThreatResourceLink, "id" | "name">): string {
  const q = link.name.trim() || link.id;
  return `/dashboard/assets?${new URLSearchParams({ q }).toString()}`;
}

export function parseRetentionDraft(raw: string, minDays = THREAT_RETENTION_MIN_DAYS, maxDays = THREAT_RETENTION_MAX_DAYS): number | null {
  const trimmed = raw.trim();
  if (!/^\d{1,3}$/.test(trimmed)) return null;
  const n = Number(trimmed);
  if (!Number.isInteger(n) || n < minDays || n > maxDays) return null;
  return n;
}

export function statusErrorText(e: unknown): string {
  const code = e instanceof ApiError ? `${e.code ?? ""} ${e.message}` : "";
  const status = e instanceof ApiError ? e.status : 0;
  if (code.includes("invalid_reason")) return `Enter a reason (1 to ${THREAT_REASON_MAX} characters).`;
  if (code.includes("invalid_status")) return "Choose open or closed.";
  if (status === 401 || status === 403) return "You do not have permission to change this detection.";
  if (status === 404) return "This detection no longer exists.";
  if (status === 503) return "The change could not be saved because auditing is unavailable. Try again shortly.";
  if (status === 400) return "The change was not accepted. Check the reason and try again.";
  return "We could not confirm that the change was saved. Reload to check before trying again.";
}

export function settingsErrorText(e: unknown): string {
  const code = e instanceof ApiError ? `${e.code ?? ""} ${e.message}` : "";
  const status = e instanceof ApiError ? e.status : 0;
  if (code.includes("mfa_required")) {
    return "Changing how long events are kept needs a sign-in with two-step verification. Set it up under Account security, then sign in again.";
  }
  if (code.includes("invalid_retention_days")) {
    return `Enter a whole number of days from ${THREAT_RETENTION_MIN_DAYS} to ${THREAT_RETENTION_MAX_DAYS}.`;
  }
  if (status === 401 || status === 403) return "Only an administrator with two-step verification can change this.";
  if (status === 503) return "The change could not be saved because auditing is unavailable. Try again shortly.";
  if (status === 400) return `Enter a whole number of days from ${THREAT_RETENTION_MIN_DAYS} to ${THREAT_RETENTION_MAX_DAYS}.`;
  return "We could not confirm that the change was saved. Reload to check before trying again.";
}
