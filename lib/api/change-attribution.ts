import { apiGet } from "./client";
import { sourceReasonLabel } from "./threats";

/**
 * Candidate recorded actions (CloudTrail) for one inventory change:
 *   GET /api/cloud/inventory/changes/{id}/who?account=<connection id>&from=<scan id>&to=<scan id>
 *
 * Mirrors API/change_attribution.go. Never declares a single cause when several actions match,
 * never reports unknown or unread periods as "nobody", and treats all cloud text as plain text.
 */

export const CHANGE_WHO_MAX_EVENTS = 50;

export const CHANGE_WHO_STATES = ["found", "none_found", "not_known"] as const;
export type ChangeWhoState = (typeof CHANGE_WHO_STATES)[number];

export const CHANGE_WHO_REASONS = [
  "no_resource_identifier",
  "retention_expired",
  "cloudtrail_not_read",
  "cloudtrail_not_subscribed",
  "cloudtrail_not_assessed",
  "period_not_read",
] as const;
export type ChangeWhoReason = (typeof CHANGE_WHO_REASONS)[number];

export const CHANGE_WHO_MULTIPLE_EVENTS_TEXT =
  "These recorded actions touched this resource between the two scans. The product does not decide which one was the cause.";
export const CHANGE_WHO_SINGLE_EVENT_TEXT =
  "This recorded action touched this resource between the two scans. It may or may not be the cause.";
export const CHANGE_WHO_NONE_FOUND_TEXT =
  "The recorded actions of the period were read and none touched it.";
export const CHANGE_WHO_PARTIAL_PERIOD_PREFIX =
  "Some of the period was not read, so other actions may be missing.";
export const CHANGE_WHO_TRUNCATED_TEXT =
  `Only the newest ${CHANGE_WHO_MAX_EVENTS} are shown.`;

const CHANGE_WHO_REASON_TEXT: Record<ChangeWhoReason, string> = {
  no_resource_identifier:
    "This resource has no identifier to match against recorded actions.",
  retention_expired:
    "The earlier scan is older than the retention period, so those recorded actions are no longer kept.",
  cloudtrail_not_read:
    "Recorded actions (CloudTrail) have not been read for this account and region.",
  cloudtrail_not_subscribed:
    "Recorded actions (CloudTrail) are not turned on for this account and region.",
  cloudtrail_not_assessed:
    "Recorded actions (CloudTrail) could not be read completely for this account and region.",
  period_not_read:
    "Recorded actions (CloudTrail) have not been read through the time of the later scan.",
};

const CHANGE_WHO_UNKNOWN_REASON_TEXT =
  "Recorded actions for this period could not be checked completely.";

const CHANGE_WHO_PATH_RE =
  /^inventory\/changes\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/who$/i;

export interface ChangeWhoSnapshot {
  scanId: string;
  observedAt: string;
  engine: string;
  fullScope: boolean;
  hadGaps: boolean;
  resources: number;
}

export interface ChangeWhoEvent {
  time: string;
  eventName: string;
  who: string;
  sourceIp: string;
  userAgent: string;
  errorCode: string | null;
}

export interface ChangeWhoResponse {
  changeId: string;
  resourceId: string;
  resourceName: string;
  region: string;
  from: ChangeWhoSnapshot;
  to: ChangeWhoSnapshot;
  state: ChangeWhoState;
  reason: string | null;
  sourceReason: string | null;
  periodComplete: boolean;
  truncated: boolean;
  events: ChangeWhoEvent[];
}

type Wire = Record<string, unknown>;
const isObj = (v: unknown): v is Wire => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isOptStr = (v: unknown): boolean => v === undefined || isStr(v);
const isNonNegInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

/** True when `path` (relative to `/api/cloud/`) is `inventory/changes/{uuid}/who`. */
export function isChangeWhoPath(path: string): boolean {
  return CHANGE_WHO_PATH_RE.test(path);
}

/** Browser/BFF path for one change's candidate recorded actions. */
export function changeWhoPath(changeId: string, account: string, from: string, to: string): string {
  const id = encodeURIComponent(changeId.trim().toLowerCase());
  const q = new URLSearchParams({
    account: account.trim().toLowerCase(),
    from: from.trim().toLowerCase(),
    to: to.trim().toLowerCase(),
  });
  return `/api/cloud/inventory/changes/${id}/who?${q.toString()}`;
}

function validateSnapshot(s: unknown, label: string): string | null {
  if (!isObj(s)) return `missing ${label}`;
  if (![s.scan_id, s.observed_at, s.engine].every(isStr)) return `malformed ${label}`;
  if (typeof s.full_scope !== "boolean" || typeof s.had_gaps !== "boolean") return `malformed ${label}`;
  if (!isNonNegInt(s.resources)) return `malformed ${label}`;
  return null;
}

function validateEvent(e: unknown): string | null {
  if (!isObj(e)) return "malformed event";
  if (![e.time, e.event_name, e.who, e.source_ip, e.user_agent].every(isStr)) return "malformed event";
  if (!isOptStr(e.error_code)) return "malformed event";
  return null;
}

/** Validates the JSON body from GET /api/cloud/inventory/changes/{id}/who. Returns an error string or null. */
export function validateChangeWho(body: unknown): string | null {
  if (!isObj(body)) return "not an object";
  if (![body.change_id, body.resource_id, body.resource_name, body.region].every(isStr)) return "missing resource fields";
  const fromErr = validateSnapshot(body.from, "from");
  if (fromErr) return fromErr;
  const toErr = validateSnapshot(body.to, "to");
  if (toErr) return toErr;
  if (!(CHANGE_WHO_STATES as readonly unknown[]).includes(body.state)) return "unknown state";
  if (!isOptStr(body.reason) || !isOptStr(body.source_reason)) return "malformed reason";
  if (typeof body.period_complete !== "boolean" || typeof body.truncated !== "boolean") return "missing period flags";
  if (!Array.isArray(body.events)) return "missing events";
  for (const ev of body.events) {
    const evErr = validateEvent(ev);
    if (evErr) return evErr;
  }
  if (body.state === "found" && body.events.length === 0) return "found with no events";
  if (body.state !== "found" && body.events.length > 0) return "events returned with non-found state";
  if (body.state === "none_found" && !body.period_complete) return "none_found with incomplete period";
  if (body.state === "not_known" && body.period_complete) return "not_known with complete period";
  return null;
}

function parseSnapshot(s: Wire): ChangeWhoSnapshot {
  return {
    scanId: s.scan_id as string,
    observedAt: s.observed_at as string,
    engine: s.engine as string,
    fullScope: s.full_scope as boolean,
    hadGaps: s.had_gaps as boolean,
    resources: s.resources as number,
  };
}

/** Parses and strictly validates the response, preserving the server's newest-first event order. */
export function parseChangeWho(body: unknown): ChangeWhoResponse {
  const problem = validateChangeWho(body);
  if (problem) throw new Error(`Recorded actions for this change could not be read (${problem}).`);
  const b = body as Wire;
  return {
    changeId: b.change_id as string,
    resourceId: b.resource_id as string,
    resourceName: b.resource_name as string,
    region: b.region as string,
    from: parseSnapshot(b.from as Wire),
    to: parseSnapshot(b.to as Wire),
    state: b.state as ChangeWhoState,
    reason: isStr(b.reason) && b.reason !== "" ? b.reason : null,
    sourceReason: isStr(b.source_reason) && b.source_reason !== "" ? b.source_reason : null,
    periodComplete: b.period_complete as boolean,
    truncated: b.truncated as boolean,
    events: (b.events as Wire[]).map((e) => ({
      time: e.time as string,
      eventName: e.event_name as string,
      who: e.who as string,
      sourceIp: e.source_ip as string,
      userAgent: e.user_agent as string,
      errorCode: isStr(e.error_code) && e.error_code !== "" ? e.error_code : null,
    })),
  };
}

export async function fetchChangeWho(path: string): Promise<ChangeWhoResponse> {
  return parseChangeWho(await apiGet<unknown>(path, "recorded actions for this change"));
}

/** Plain-English explanation for a gap reason constant (plus source_reason when reported). */
export function changeWhoReasonText(reason: string | null | undefined, sourceReason?: string | null): string {
  const base = (reason && CHANGE_WHO_REASON_TEXT[reason as ChangeWhoReason]) || CHANGE_WHO_UNKNOWN_REASON_TEXT;
  const rawSrc = sourceReason?.trim() ?? "";
  if (!rawSrc) return base;
  const src = sourceReasonLabel(rawSrc).replace(/\.$/, "");
  return `${base} Reason: ${src}.`;
}

/** Plain-English sentence for `state === "not_known"`. Never claims nobody acted. */
export function changeWhoNotKnownText(reason: string | null | undefined, sourceReason?: string | null): string {
  return `Who changed this is not known. ${changeWhoReasonText(reason, sourceReason)}`;
}

/** Plain-English lead sentence matching the response state and event count. */
export function changeWhoSummaryText(data: Pick<ChangeWhoResponse, "state" | "reason" | "sourceReason" | "events">): string {
  if (data.state === "found") {
    return data.events.length > 1 ? CHANGE_WHO_MULTIPLE_EVENTS_TEXT : CHANGE_WHO_SINGLE_EVENT_TEXT;
  }
  if (data.state === "none_found") return CHANGE_WHO_NONE_FOUND_TEXT;
  return changeWhoNotKnownText(data.reason, data.sourceReason);
}
