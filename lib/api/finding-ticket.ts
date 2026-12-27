import { ApiError, apiGet } from "./client";

/**
 * Linked Jira and ServiceNow ticket(s) for a finding.
 * Mirrors API/finding_ticket_api.go:
 *   GET /api/findings/{id}/ticket
 *
 * Read-only. Ticket status is never the finding's status, and a ticket marked
 * done never closes a finding. Unknown values are always shown as such, and all
 * text from the API and ticket systems is treated strictly as plain text.
 */

export type FindingTicketSyncState = "ok" | "unknown";
export type FindingTicketSummaryState = "ok" | "unknown" | "none";

export interface FindingTicketItem {
  routeId: string;
  routeType: string;
  link: string;
  key: string;
  externalId: string;
  status: string;
  statusGroup: string;
  state: FindingTicketSyncState;
  reason?: string;
  lastReadAt: string | null;
  lastGoodReadAt: string | null;
  fixedCommentStatus: string;
  fixedCommentAt: string | null;
  mismatch: boolean;
  notice?: string;
}

export interface FindingTicketResponse {
  findingId: string;
  findingStatus: string;
  link: string;
  key: string;
  status: string;
  statusGroup: string;
  state: FindingTicketSummaryState;
  reason?: string;
  lastReadAt: string | null;
  lastGoodReadAt: string | null;
  mismatch: boolean;
  notice?: string;
  tickets: FindingTicketItem[];
}

export function findingTicketPath(findingId: string): string {
  return `/api/findings/${encodeURIComponent(findingId)}/ticket`;
}

// ── validation & BFF planning ──────────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isOptStr = (v: unknown): boolean => v === undefined || isStr(v);
const isNullOrStr = (v: unknown): boolean => v === null || isStr(v);
const isSyncState = (v: unknown): v is FindingTicketSyncState => v === "ok" || v === "unknown";
const isSummaryState = (v: unknown): v is FindingTicketSummaryState => v === "ok" || v === "unknown" || v === "none";

export type FindingTicketPlan = { ok: true; path: string } | { ok: false; status: number; message: string };

/** What the BFF may send upstream for GET /api/findings/{id}/ticket: only a valid UUID, lowercased. */
export function planFindingTicketRequest(id: string): FindingTicketPlan {
  if (!UUID.test(id)) return { ok: false, status: 404, message: "finding not found" };
  return { ok: true, path: `/api/findings/${id.toLowerCase()}/ticket` };
}

function validateFindingTicketItem(item: unknown): string | null {
  if (!isObj(item)) return "malformed ticket entry";
  if (
    ![
      item.routeId,
      item.routeType,
      item.link,
      item.key,
      item.externalId,
      item.status,
      item.statusGroup,
      item.fixedCommentStatus,
    ].every(isStr)
  ) {
    return "malformed ticket entry";
  }
  if (!isSyncState(item.state)) return "unknown ticket state";
  if (!isOptStr(item.reason) || !isOptStr(item.notice)) return "malformed ticket text";
  if (![item.lastReadAt, item.lastGoodReadAt, item.fixedCommentAt].every(isNullOrStr)) {
    return "malformed ticket timestamp";
  }
  if (typeof item.mismatch !== "boolean") return "malformed ticket mismatch flag";
  return null;
}

/** Returns a reason string when the response does not match API/finding_ticket_api.go, else null. */
export function validateFindingTicketResponse(b: unknown): string | null {
  if (!isObj(b)) return "not an object";
  if (!isStr(b.findingId) || b.findingId === "") return "missing findingId";
  if (![b.findingStatus, b.link, b.key, b.status, b.statusGroup].every(isStr)) {
    return "malformed ticket summary";
  }
  if (!isSummaryState(b.state)) return "unknown ticket summary state";
  if (!isOptStr(b.reason) || !isOptStr(b.notice)) return "malformed ticket summary text";
  if (!isNullOrStr(b.lastReadAt) || !isNullOrStr(b.lastGoodReadAt)) {
    return "malformed ticket summary timestamp";
  }
  if (typeof b.mismatch !== "boolean") return "malformed ticket summary mismatch flag";
  if (!Array.isArray(b.tickets)) return "missing tickets array";
  for (const item of b.tickets) {
    const problem = validateFindingTicketItem(item);
    if (problem) return problem;
  }
  return null;
}

// ── browser fetcher ────────────────────────────────────────────────────────

/** Fetches GET /api/findings/{id}/ticket. A malformed body is a 502 error, never an empty state. */
export async function fetchFindingTicket(
  findingId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<FindingTicketResponse> {
  const body = await apiGet<unknown>(findingTicketPath(findingId), "linked ticket", opts);
  const problem = validateFindingTicketResponse(body);
  if (problem) throw new ApiError(502, `linked ticket: incomplete answer (${problem})`);
  return body as FindingTicketResponse;
}

// ── display helpers (pure) ─────────────────────────────────────────────────

function humanizeToken(raw: string): string {
  const clean = raw.trim().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  if (!clean) return "";
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

/**
 * Accepts only absolute https:// URLs without embedded credentials or control
 * characters. Returns null for everything else so the key renders as plain text.
 */
export function safeHttpsTicketLink(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed === "" || /[\x00-\x1f\x7f\s]/.test(trimmed)) return null;
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.hostname === "" || u.username !== "" || u.password !== "") {
    return null;
  }
  return u.toString();
}

export function ticketServiceLabel(routeType: string): string {
  switch (routeType.trim().toLowerCase()) {
    case "jira":
      return "Jira";
    case "servicenow":
      return "ServiceNow";
    case "":
      return "Unknown service";
    default:
      return routeType.trim();
  }
}

export function ticketStatusGroupLabel(group: string): string {
  const normalized = group.trim().toLowerCase();
  switch (normalized) {
    case "open":
    case "to_do":
    case "todo":
    case "new":
      return "Open";
    case "in_progress":
    case "in progress":
    case "indeterminate":
      return "In progress";
    case "done":
    case "closed":
    case "resolved":
    case "cancelled":
    case "canceled":
      return "Done";
    case "unknown":
    case "":
      return "Not known";
    default:
      return humanizeToken(group);
  }
}

export function ticketReasonLabel(reason: string | undefined): string {
  const normalized = (reason ?? "").trim().toLowerCase();
  switch (normalized) {
    case "":
    case "not_read_yet":
      return "Not read yet";
    case "unauthorized":
    case "auth_failed":
    case "invalid_credentials":
      return "Sign-in details were rejected";
    case "forbidden":
      return "Access was refused";
    case "not_found":
      return "Ticket was not found";
    case "rate_limited":
      return "Too many requests; waiting to try again";
    case "timeout":
      return "The ticket system did not answer in time";
    case "egress_refused":
      return "The ticket system address is not allowed";
    case "route_disabled":
      return "The alert route is turned off";
    case "route_missing":
      return "The alert route was deleted";
    case "config_invalid":
      return "The alert route settings are incomplete";
    case "network_error":
    case "transport_error":
    case "dial_failed":
    case "dns_temporary":
    case "dns_not_found":
      return "Could not reach the ticket system";
    case "provider_error":
    case "provider_rejected":
    case "invalid_response":
      return "The ticket system returned an unexpected answer";
    case "http_4xx":
      return "The ticket system refused the read";
    case "http_5xx":
      return "The ticket system had an error";
    default:
      return humanizeToken(reason ?? "") || "Not read yet";
  }
}

export function ticketFixedCommentLabel(status: string): string {
  const normalized = status.trim().toLowerCase();
  switch (normalized) {
    case "":
    case "none":
    case "not_sent":
    case "not_added":
      return "Not added";
    case "added":
    case "sent":
    case "posted":
    case "ok":
    case "done":
      return "Added";
    case "pending":
    case "queued":
      return "Queued";
    case "failed":
    case "error":
      return "Could not be added";
    case "skipped":
    case "not_needed":
      return "Not needed";
    default:
      return humanizeToken(status) || "Not known";
  }
}

export function ticketMismatchNotice(ticket: Pick<FindingTicketItem, "mismatch" | "notice">): string | null {
  if (!ticket.mismatch) return null;
  const text = ticket.notice?.trim();
  return text || "This ticket is marked done, but the last scan still sees this problem. Closing a ticket does not close the finding.";
}
