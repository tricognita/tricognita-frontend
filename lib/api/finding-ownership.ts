import { ApiError, apiGet } from "./client";

/**
 * Who is working on a finding and by when: the `ownership` of a finding, PUT /api/findings/{id}/ownership and
 * GET /api/findings/assignees. An owner's email is present only when the API chose to send it.
 */

export interface FindingOwnership {
  owner: { id: string; name: string; email?: string } | null;
  /** The stored owner can no longer be named; the API never says who it was. */
  owner_inactive?: boolean;
  due_date: string | null;
  overdue: boolean;
  note: string;
  version: number;
  updated_at: string;
}

/** Who is responsible for a finding, and whether that was set on the finding or follows from an ownership rule. */
export interface AssignedOwner {
  owner: { id: string; name: string; email?: string } | null;
  source: "finding" | "rule";
  rule_id?: string;
  owner_inactive?: boolean;
}

export interface OwnershipUpdate {
  owner_id: string | null;
  due_date: string | null;
  note: string;
  version: number;
  /** Leaves the stored owner unchanged; only with owner_id null. */
  keep_owner?: boolean;
}

export interface Assignee {
  id: string;
  name: string;
}

export const NOTE_MAX = 500;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";

export function validateOwnership(o: unknown): string | null {
  const bad = "finding with malformed ownership";
  if (!isObj(o)) return bad;
  if (o.owner !== null && !(isObj(o.owner) && isStr(o.owner.id) && isStr(o.owner.name))) return bad;
  if (!(o.due_date === null || isStr(o.due_date)) || typeof o.overdue !== "boolean" || !isStr(o.note)) return bad;
  return typeof o.version === "number" && isStr(o.updated_at) ? null : bad;
}

export function validateAssigned(a: unknown): boolean {
  return isObj(a) && (a.source === "finding" || a.source === "rule") && (a.owner === null || (isObj(a.owner) && isStr(a.owner.id) && isStr(a.owner.name)));
}

export function validateAssignees(b: unknown): string | null {
  const list = isObj(b) ? b.assignees : null;
  return Array.isArray(list) && list.every((a) => isObj(a) && isStr(a.id) && isStr(a.name)) ? null : "missing list of people";
}

export type OwnershipPlan = { ok: true; path: string; body: string } | { ok: false; status: number; message: string };

/** What the BFF may send upstream: a well-formed id and only the known fields. The API decides the rest. */
export function planOwnershipUpdate(id: string, input: unknown): OwnershipPlan {
  if (!UUID.test(id)) return { ok: false, status: 404, message: "finding not found" };
  const invalid: OwnershipPlan = { ok: false, status: 400, message: "Send {owner_id, due_date, note, version, keep_owner?}." };
  if (!isObj(input)) return invalid;
  const { owner_id = null, due_date = null, note = "", version, keep_owner } = input;
  if (!(owner_id === null || (isStr(owner_id) && owner_id !== ""))) return invalid;
  if (!(due_date === null || (isStr(due_date) && DATE.test(due_date)))) return invalid;
  if (!isStr(note) || typeof version !== "number" || !Number.isInteger(version) || version < 0) return invalid;
  if (!(keep_owner === undefined || typeof keep_owner === "boolean") || (keep_owner && owner_id !== null)) return invalid;
  const body = JSON.stringify({ owner_id, due_date, note, version, ...(keep_owner ? { keep_owner } : {}) });
  return { ok: true, path: `/api/findings/${id.toLowerCase()}/ownership`, body };
}

export async function fetchAssignees(): Promise<Assignee[]> {
  const body = await apiGet<unknown>("/api/findings/assignees", "the list of people");
  const problem = validateAssignees(body);
  if (problem) throw new ApiError(502, `assignees: incomplete answer (${problem})`);
  return (body as { assignees: Assignee[] }).assignees;
}

// ── form ───────────────────────────────────────────────────────────────────

export const KEEP_OWNER = "__keep__";

export interface OwnershipDraft {
  /** A person's id, "" for unassigned, or KEEP_OWNER for an owner who can no longer be named. */
  owner: string;
  due: string;
  note: string;
}

export function initialDraft(o: FindingOwnership | null): OwnershipDraft {
  return { owner: o?.owner_inactive ? KEEP_OWNER : (o?.owner?.id ?? ""), due: o?.due_date ?? "", note: o?.note ?? "" };
}

export function ownershipUpdate(o: FindingOwnership | null, d: OwnershipDraft): OwnershipUpdate {
  const keep = d.owner === KEEP_OWNER;
  return {
    owner_id: keep || d.owner === "" ? null : d.owner,
    ...(keep ? { keep_owner: true } : {}),
    due_date: d.due || null,
    note: d.note,
    version: o?.version ?? 0,
  };
}

// ── display ────────────────────────────────────────────────────────────────

export function ownerLabel(o: FindingOwnership | null): string {
  if (o?.owner) return o.owner.name || "Unnamed user";
  return o?.owner_inactive ? "Owner no longer active" : "Unassigned";
}

/** Who is responsible, in words. A rule whose person has left says so and names nobody else. */
export function assignedLabel(a: AssignedOwner | null | undefined): string {
  if (a?.owner) return a.owner.name || "Unnamed user";
  return a ? "Unassigned: owner no longer active" : "Unassigned";
}

/** A due date is a calendar date, so it is formatted in UTC and never moves with the viewer's time zone. */
export function formatDueDate(due: string | null | undefined): string {
  if (!due) return "No due date";
  const d = new Date(`${due}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return due;
  return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
}

export function ownershipErrorText(e: unknown): string {
  const status = e instanceof ApiError ? e.status : 0;
  const message = e instanceof ApiError ? `${e.code ?? ""} ${e.message}` : "";
  if (status === 409) return "Someone else changed this while you were editing. Reload to see their change, then make yours again.";
  if (message.includes("invalid_owner")) return "That person can no longer be assigned. Choose someone else.";
  if (message.includes("invalid_due_date")) return "Choose a due date from today up to two years ahead.";
  if (message.includes("invalid_note")) return `The note must be at most ${NOTE_MAX} characters.`;
  if (status === 401 || status === 403) return "You do not have permission to change who owns this finding.";
  if (status === 404) return "This finding is no longer available.";
  if (status === 400) return "The change was not accepted. Check the fields and try again.";
  return "We could not confirm that the change was saved. Reload to check before trying again.";
}
