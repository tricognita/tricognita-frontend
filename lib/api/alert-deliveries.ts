import { ApiError, apiGet } from "./client";

/**
 * Alert delivery status and redrive, through the BFF.
 *
 * The API never returns a destination URL, a secret, a payload or provider text, and nothing here asks for one.
 * Every label is derived from the server's `status` alone: "Delivered" is shown for `delivered` and for nothing else,
 * and a redrive that was accepted is "Queued for redelivery", never a delivery.
 */

export type DeliveryStatus = "pending" | "in_flight" | "delivered" | "failed" | "uncertain";
export const DELIVERY_STATUSES: readonly DeliveryStatus[] = ["pending", "in_flight", "delivered", "failed", "uncertain"];

export interface AlertDelivery {
  id: string;
  routeId: string;
  routeName: string;
  routeType: string;
  eventType: string;
  status: DeliveryStatus;
  attempts: number;
  createdAt: string;
  finishedAt: string | null;
  nextAttemptAt: string | null;
  /** A closed server-side enum (migration 042), or null. Unknown values are kept and rendered generically. */
  errorCategory: string | null;
  httpClass: string | null;
  redrivable: boolean;
  requiresDuplicateConfirmation: boolean;
}

export interface AlertDeliveryPage {
  deliveries: AlertDelivery[];
  nextCursor: string | null;
}

export const STATUS_LABEL: Record<DeliveryStatus, string> = {
  pending: "Queued",
  in_flight: "Sending",
  delivered: "Delivered",
  failed: "Failed",
  uncertain: "Uncertain",
};

export type StatusIntent = "success" | "warning" | "danger" | "info" | "neutral";
export const STATUS_INTENT: Record<DeliveryStatus, StatusIntent> = {
  pending: "info",
  in_flight: "info",
  delivered: "success",
  failed: "danger",
  uncertain: "warning",
};

/** The two states an administrator needs to look at, which is the list's default. */
export const NEEDS_ATTENTION: readonly DeliveryStatus[] = ["failed", "uncertain"];

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const isStatus = (v: unknown): v is DeliveryStatus => DELIVERY_STATUSES.includes(v as DeliveryStatus);

/**
 * One row from the API. A row whose status is not one of the five known values is dropped by the caller (null here):
 * showing an unknown state as some known label would be a claim nobody made.
 */
export function adaptDelivery(raw: unknown): AlertDelivery | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = str(r.id);
  if (!id || !isStatus(r.status)) return null;
  const status = r.status;
  const attempts = typeof r.attempts === "number" && Number.isFinite(r.attempts) && r.attempts >= 0 ? Math.floor(r.attempts) : 0;
  return {
    id,
    routeId: str(r.routeId) ?? "",
    routeName: str(r.routeName) ?? "(unnamed route)",
    routeType: str(r.routeType) ?? "",
    eventType: str(r.eventType) ?? "",
    status,
    attempts,
    createdAt: str(r.createdAt) ?? "",
    finishedAt: str(r.finishedAt),
    nextAttemptAt: str(r.nextAttemptAt),
    errorCategory: str(r.errorCategory),
    httpClass: str(r.httpClass),
    // Only failed/uncertain can be sent again, whatever a malformed answer claims.
    redrivable: r.redrivable === true && (status === "failed" || status === "uncertain"),
    requiresDuplicateConfirmation: r.requiresDuplicateConfirmation === true && status === "uncertain",
  };
}

export function adaptDeliveryPage(body: unknown): AlertDeliveryPage {
  const b = body !== null && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const list = Array.isArray(b.deliveries) ? b.deliveries : [];
  const deliveries: AlertDelivery[] = [];
  for (const raw of list) {
    const d = adaptDelivery(raw);
    if (d) deliveries.push(d);
  }
  return { deliveries, nextCursor: str(b.nextCursor) };
}

export async function fetchAlertDeliveries(opts: {
  statuses?: readonly DeliveryStatus[];
  before?: string | null;
  limit?: number;
} = {}): Promise<AlertDeliveryPage> {
  const qs = new URLSearchParams();
  if (opts.statuses && opts.statuses.length > 0) qs.set("status", opts.statuses.join(","));
  if (opts.limit) qs.set("limit", String(opts.limit));
  if (opts.before) qs.set("before", opts.before);
  const q = qs.toString();
  const body = await apiGet<unknown>(`/api/alert-deliveries${q ? `?${q}` : ""}`, "alert delivery status");
  return adaptDeliveryPage(body);
}

/** What a category means for the reader and what to do. Unknown values get a generic, honest answer. */
export interface Explanation {
  meaning: string;
  action: string;
}

const MAYBE_RECEIVED: Explanation = {
  meaning: "The destination may have received this alert; Tricognita could not confirm it.",
  action: "Check the destination first. Sending again can create a duplicate.",
};
const NOT_SENT: Explanation = {
  meaning: "The alert did not reach the destination.",
  action: "Check that the destination is reachable, then send again.",
};
const PERMANENT: Explanation = {
  meaning: "The destination refused the alert, or the route cannot deliver it.",
  action: "Fix the route configuration, then send again.",
};

const BY_CATEGORY: Record<string, Explanation> = {
  http_5xx: MAYBE_RECEIVED,
  timeout: MAYBE_RECEIVED,
  transport_error: MAYBE_RECEIVED,
  canceled: MAYBE_RECEIVED,
  provider_error: MAYBE_RECEIVED,
  lease_expired_after_send: MAYBE_RECEIVED,
  dial_failed: NOT_SENT,
  dns_temporary: NOT_SENT,
  lease_expired_unsent: NOT_SENT,
  rate_limited: {
    meaning: "The destination asked Tricognita to slow down, so the alert was not delivered.",
    action: "Wait a little, then send again.",
  },
  egress_refused: PERMANENT,
  dns_not_found: PERMANENT,
  config_invalid: PERMANENT,
  http_3xx: PERMANENT,
  http_4xx: PERMANENT,
  provider_rejected: PERMANENT,
  route_disabled: {
    meaning: "The route was disabled, so the alert was not sent.",
    action: "Enable the route again if you want alerts sent to it, then send again.",
  },
  route_missing: {
    meaning: "The route was deleted, so the alert could not be sent.",
    action: "Add the route again if you want alerts sent to this destination.",
  },
};

export function explainDelivery(d: Pick<AlertDelivery, "status" | "errorCategory">): Explanation {
  switch (d.status) {
    case "delivered":
      return { meaning: "The destination acknowledged this alert.", action: "Nothing to do." };
    case "pending":
      return { meaning: "Waiting to be sent.", action: "Nothing to do; this refreshes on its own." };
    case "in_flight":
      return { meaning: "Being sent now.", action: "Nothing to do; check again shortly." };
    default: {
      const known = d.errorCategory ? BY_CATEGORY[d.errorCategory] : undefined;
      if (known) return known;
      return d.status === "uncertain"
        ? MAYBE_RECEIVED
        : { meaning: "The alert was not delivered.", action: "Check the route, then send again." };
    }
  }
}

export const REASON_MIN = 10;
export const REASON_MAX = 300;

export function reasonProblem(reason: string): string | null {
  const n = reason.trim().length;
  if (n < REASON_MIN) return `Give a reason of at least ${REASON_MIN} characters.`;
  if (n > REASON_MAX) return `Keep the reason to ${REASON_MAX} characters or fewer.`;
  return null;
}

export interface RedriveResult {
  id: string;
  queued: true;
  previousStatus: "failed" | "uncertain";
  status: "pending";
}

/** A refusal or failure of a redrive as a sentence the reader can act on. Never echoes server text. */
export function redriveErrorMessage(status: number, code?: string | null, currentStatus?: string | null): string {
  if (status === 0) return "Tricognita could not be reached, so it is not known whether this alert was queued. Refresh the list before trying again.";
  switch (code) {
    case "reason_required":
      return `A reason of ${REASON_MIN} to ${REASON_MAX} characters is required.`;
    case "invalid_body":
      return "The request was not accepted. Check the reason and try again.";
    case "mfa_required":
      return "Sending an alert again needs two-step verification on your account. Turn it on in Account security, sign in again, then retry.";
    case "forbidden":
      return "Only an administrator can send an alert again.";
    case "not_found":
      return "This delivery no longer exists. Refresh the list.";
    case "duplicate_risk_confirmation_required":
      return "Confirm that you understand this may send a duplicate, then try again.";
    case "not_redrivable": {
      const s = currentStatus && isStatus(currentStatus) ? STATUS_LABEL[currentStatus].toLowerCase() : null;
      return s ? `This alert is now ${s}, so it cannot be sent again. Refresh the list.` : "This alert cannot be sent again. Refresh the list.";
    }
  }
  if (status === 403) return "Only an administrator with two-step verification can send an alert again.";
  if (status === 404) return "This delivery no longer exists. Refresh the list.";
  if (status === 429) return "Too many requests. Wait a moment, then try again.";
  if (status === 409) return "This alert cannot be sent again right now. Refresh the list.";
  if (status >= 500) return "Tricognita could not complete this request. Refresh the list to see whether the alert was queued.";
  return "The request was not accepted. Nothing was changed.";
}

export class RedriveError extends ApiError {}

export async function redriveAlertDelivery(id: string, reason: string, confirmDuplicateRisk: boolean): Promise<RedriveResult> {
  let res: Response;
  try {
    res = await fetch(`/api/alert-deliveries/${encodeURIComponent(id)}/redrive`, {
      method: "POST",
      credentials: "same-origin",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ reason: reason.trim(), confirmDuplicateRisk }),
    });
  } catch {
    throw new RedriveError(0, redriveErrorMessage(0));
  }
  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = await res.json();
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
  } catch {
    // No readable body.
  }
  const code = typeof body.error === "string" ? body.error : undefined;
  if (res.status === 202 && body.queued === true && body.status === "pending" && typeof body.id === "string") {
    return {
      id: body.id,
      queued: true,
      previousStatus: body.previousStatus === "uncertain" ? "uncertain" : "failed",
      status: "pending",
    };
  }
  if (res.ok) throw new RedriveError(res.status, "The answer could not be read, so it is not known whether the alert was queued. Refresh the list.");
  throw new RedriveError(res.status, redriveErrorMessage(res.status, code, typeof body.status === "string" ? body.status : null), code);
}
