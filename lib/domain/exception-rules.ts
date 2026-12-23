import type { Exception } from "./entities";

/**
 * Rules for recording and approving a risk exception (ADR-002). They mirror the Go API
 * (api/exceptions_api.go), which re-checks every one of them; this copy exists so the form can say
 * what is wrong before a request is sent, never instead of the server's answer.
 */

export const EXCEPTION_MAX_DAYS = 180;
export const EXCEPTION_REASON_MIN = 10;
export const EXCEPTION_REASON_MAX = 2000;
const DAY_MS = 86_400_000;

export interface ExceptionDraft {
  controlId: string;
  reason: string;
  /** A calendar date, YYYY-MM-DD (the value of an <input type="date">). */
  expiresOn: string;
}

export interface ExceptionDraftCheck {
  errors: { controlId?: string; reason?: string; expiresOn?: string };
  /** RFC 3339, set only when the draft is valid. */
  expiresAt?: string;
}

/** The latest date an exception may run to, as YYYY-MM-DD (UTC), given the caller's clock. */
export function latestExpiryDate(nowMs: number): string {
  return new Date(nowMs + EXCEPTION_MAX_DAYS * DAY_MS).toISOString().slice(0, 10);
}

export function checkExceptionDraft(draft: ExceptionDraft, nowMs: number): ExceptionDraftCheck {
  const errors: ExceptionDraftCheck["errors"] = {};
  if (!draft.controlId) errors.controlId = "Choose the control this exception covers.";

  const reason = draft.reason.trim();
  const n = [...reason].length;
  if (n < EXCEPTION_REASON_MIN || n > EXCEPTION_REASON_MAX) {
    errors.reason = `Give a reason of ${EXCEPTION_REASON_MIN} to ${EXCEPTION_REASON_MAX} characters (now ${n}).`;
  }

  let expiresAt: string | undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.expiresOn)) {
    errors.expiresOn = "Choose the date the exception lapses.";
  } else {
    const endOfDay = Date.parse(`${draft.expiresOn}T23:59:59Z`);
    const limit = nowMs + EXCEPTION_MAX_DAYS * DAY_MS;
    if (Number.isNaN(endOfDay) || endOfDay <= nowMs) {
      errors.expiresOn = "The expiry must be in the future.";
    } else if (draft.expiresOn > latestExpiryDate(nowMs)) {
      errors.expiresOn = `An exception may last at most ${EXCEPTION_MAX_DAYS} days.`;
    } else {
      // The last permitted day ends after the limit; stop just inside it.
      expiresAt = new Date(Math.min(endOfDay, limit - 60_000)).toISOString().replace(/\.\d{3}Z$/, "Z");
    }
  }
  return Object.keys(errors).length === 0 ? { errors, expiresAt } : { errors };
}

/** Compared the way the server does: trimmed, case-insensitive. */
export function sameIdentity(a: string | null | undefined, b: string | null | undefined): boolean {
  const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();
  return norm(a) !== "" && norm(a) === norm(b);
}

/** Approve is for a manager other than the requester, and only while the exception is PENDING. */
export function mayApproveException(e: Exception, viewerEmail: string | null | undefined, canManage: boolean): boolean {
  return canManage && e.state === "PENDING" && !sameIdentity(e.requestedBy, viewerEmail);
}

/** Revoke is for a manager, on a record that still holds or awaits approval. */
export function mayRevokeException(e: Exception, canManage: boolean): boolean {
  return canManage && (e.state === "PENDING" || e.state === "ACTIVE");
}
