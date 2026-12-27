/** Browser side of access reviews: the wire shapes and the words for each value and refusal. */
import { NotImplementedError } from "@/lib/data/types";
import { ApiError } from "./client";

export type EntryState = "keep" | "remove" | "pending" | "overdue";

export interface ReviewSummary {
  id: string;
  asOf: string;
  openedBy: string;
  dueDate: string;
  overdue: boolean;
  completedAt: string | null;
  total: number;
  undecided: number;
}

export interface ReviewEntry {
  userId: string;
  email: string;
  name: string;
  role: string;
  mfa: "on" | "off" | "unknown";
  lastSignIn: string | null;
  /** null: could not be read. Empty: none. */
  apiKeys: { name: string; prefix: string; expiresAt: string | null }[] | null;
  state: EntryState;
  decidedBy: string;
  own: boolean;
}

export interface Review extends ReviewSummary {
  keysWithoutCreator: number;
  entries: ReviewEntry[];
}

type Wire = Record<string, unknown>;
const STATES: EntryState[] = ["keep", "remove", "pending", "overdue"];
const str = (v: unknown) => (typeof v === "string" ? v : "");
const orNull = (v: unknown) => (typeof v === "string" && v ? v : null);
const unreadable = () => new Error("The access review could not be read.");

function summary(v: unknown): ReviewSummary {
  const r = v as Wire | null;
  if (!r || typeof r.id !== "string" || typeof r.as_of !== "string" || typeof r.due_date !== "string" ||
      typeof r.total !== "number" || typeof r.undecided !== "number") throw unreadable();
  return {
    id: r.id, asOf: r.as_of, openedBy: str(r.opened_by), dueDate: r.due_date, overdue: r.overdue === true,
    completedAt: orNull(r.completed_at), total: r.total, undecided: r.undecided,
  };
}

export function parseReviews(body: unknown): ReviewSummary[] {
  const list = (body as Wire | null)?.reviews;
  if (!Array.isArray(list)) throw unreadable();
  return list.map(summary);
}

function entry(v: unknown): ReviewEntry {
  const e = v as Wire | null;
  // A state this screen does not know is never shown as a decision.
  if (!e || typeof e.user_id !== "string" || typeof e.email !== "string" || !STATES.includes(e.state as EntryState)) throw unreadable();
  return {
    userId: e.user_id, email: e.email, name: str(e.name), role: str(e.role),
    mfa: e.mfa === "on" || e.mfa === "off" ? e.mfa : "unknown",
    lastSignIn: orNull(e.last_sign_in),
    apiKeys: Array.isArray(e.api_keys)
      ? (e.api_keys as Wire[]).map((k) => ({ name: str(k.name), prefix: str(k.prefix), expiresAt: orNull(k.expires_at) }))
      : null,
    state: e.state as EntryState, decidedBy: str(e.decided_by), own: e.own === true,
  };
}

export function parseReview(body: unknown): Review {
  const r = body as Wire | null;
  const base = summary(r);
  const entries = r?.entries === undefined && base.total === 0 ? [] : r?.entries;
  // Every user of the review or none of it: a short list must not look complete.
  if (!Array.isArray(entries) || entries.length !== base.total) throw unreadable();
  return { ...base, keysWithoutCreator: Number(r?.keys_without_creator ?? 0), entries: entries.map(entry) };
}

export const MFA_LABEL = { on: "Two-step verification on", off: "Two-step verification off", unknown: "Two-step verification unknown" };
export const STATE_LABEL: Record<EntryState, string> = { keep: "Keep", remove: "Removed", pending: "Not decided", overdue: "Overdue, not decided" };

const NOT_AVAILABLE = "Access reviews are not available on this deployment yet.";

const SENTENCES: Record<string, string> = {
  cannot_review_own_access: "You cannot decide your own access. Ask another administrator.",
  already_decided: "This entry has already been decided. Reload to see the decision.",
  review_completed: "This review is already completed.",
  undecided_entries: "Every entry needs a decision before the review can be completed.",
  last_admin: "This would remove the last administrator of the organisation, so nothing was changed.",
  too_many_users: "There are too many users for one review, so none was opened.",
  invalid_due_date: "Choose a due date from today up to one year ahead.",
  not_found: "That item no longer exists. Reload the page.",
  organisation_admin_only: "Only an administrator of the organisation can run access reviews.",
  mfa_required: "Access reviews need two-step verification on your current sign-in. Set it up under Account security, then sign in again.",
};

export function reviewError(e: unknown): string {
  if (e instanceof NotImplementedError) return NOT_AVAILABLE;
  const known = e instanceof ApiError && e.code ? SENTENCES[e.code] : undefined;
  return known ?? "This could not be completed. Reload the page to check what was saved, then try again.";
}
