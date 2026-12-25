import { ApiError, apiGet, apiSend } from "./client";

/**
 * Fix deadlines: the `sla` of a finding, and GET / PUT /api/findings/sla-policy, the days to fix per severity.
 * The API decides every status; nothing is computed here.
 */

export const SLA_STATUSES = ["on_time", "due_soon", "overdue", "paused", "not_assessed"] as const;

export interface FindingSla {
  status: (typeof SLA_STATUSES)[number];
  dueDate: string | null;
  /** "manual": set by hand, which wins over the policy. Empty when not assessed. */
  source: "manual" | "policy" | "";
  daysOverdue: number;
}

export const SLA_SEVERITIES = ["critical", "high", "medium", "low", "informational"] as const;
export type SlaSeverity = (typeof SLA_SEVERITIES)[number];
export const SLA_MAX_DAYS = 365;

export interface SlaPolicy {
  /** 0: none was ever set. */
  version: number;
  /** null: no deadline for that severity. */
  days: Record<SlaSeverity, number | null>;
  updatedAt: string | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isDays = (v: unknown) => v === null || (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= SLA_MAX_DAYS);
const isVersion = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const isDaysTable = (v: unknown): v is SlaPolicy["days"] =>
  isObj(v) && Object.keys(v).length === SLA_SEVERITIES.length && SLA_SEVERITIES.every((s) => s in v && isDays(v[s]));

export function validateSla(s: unknown): string | null {
  const bad = "finding with malformed deadline";
  if (!isObj(s) || !(SLA_STATUSES as readonly unknown[]).includes(s.status) || typeof s.daysOverdue !== "number") return bad;
  if (s.status === "not_assessed") return null;
  return typeof s.dueDate === "string" && (s.source === "manual" || s.source === "policy") ? null : bad;
}

export function validateSlaPolicy(b: unknown): string | null {
  if (!isObj(b) || !isVersion(b.version) || !isDaysTable(b.days)) return "malformed deadline policy";
  return b.updatedAt === null || typeof b.updatedAt === "string" ? null : "malformed deadline policy";
}

export type SlaPolicyPlan = { ok: true; body: string } | { ok: false; status: number; message: string };

/** What the BFF may send upstream: only the known fields. */
export function planSlaPolicyUpdate(input: unknown): SlaPolicyPlan {
  if (!isObj(input) || !isVersion(input.version) || !isDaysTable(input.days)) {
    return { ok: false, status: 400, message: `Send {version, days}, with 1 to ${SLA_MAX_DAYS} days or null for each severity.` };
  }
  return { ok: true, body: JSON.stringify({ version: input.version, days: input.days }) };
}

const PATH = "/api/findings/sla-policy";

function parsePolicy(body: unknown): SlaPolicy {
  const problem = validateSlaPolicy(body);
  if (problem) throw new ApiError(502, `deadlines: incomplete answer (${problem})`);
  return body as SlaPolicy;
}

export const fetchSlaPolicy = async () => parsePolicy(await apiGet<unknown>(PATH, "the deadlines"));
export const saveSlaPolicy = async (version: number, days: SlaPolicy["days"]) =>
  parsePolicy(await apiSend<unknown>("PUT", PATH, "change the deadlines", { version, days }));

// ── form and display ───────────────────────────────────────────────────────

export type SlaDraft = Record<SlaSeverity, string>;

const perSeverity = <T>(f: (s: SlaSeverity) => T) => Object.fromEntries(SLA_SEVERITIES.map((s) => [s, f(s)])) as Record<SlaSeverity, T>;

export const slaDraft = (p: SlaPolicy): SlaDraft => perSeverity((s) => (p.days[s] === null ? "" : String(p.days[s])));

/** null when a field is neither empty nor a whole number of days in range. */
export function slaDraftDays(d: SlaDraft): SlaPolicy["days"] | null {
  const days = perSeverity((s) => (d[s].trim() === "" ? null : /^\d{1,3}$/.test(d[s].trim()) ? Number(d[s]) : NaN));
  return isDaysTable(days) ? days : null;
}

export function slaLabel(s: FindingSla): string {
  switch (s.status) {
    case "on_time":
      return "On time";
    case "due_soon":
      return "Due soon";
    case "overdue":
      return `Overdue by ${s.daysOverdue} ${s.daysOverdue === 1 ? "day" : "days"}`;
    case "paused":
      return "Paused: risk accepted";
    default:
      return "Not assessed";
  }
}

export function slaPolicyErrorText(e: unknown): string {
  const code = e instanceof ApiError ? e.code : undefined;
  if (code === "version_conflict") return "Someone else changed the deadlines while you were editing. Reload to see their change, then make yours again.";
  if (code === "mfa_required") return "Changing the deadlines needs a sign-in with two-step verification. Set it up under Account security, then sign in again.";
  if (e instanceof ApiError && (e.status === 401 || e.status === 403)) return "Only an administrator can change the deadlines.";
  if (e instanceof ApiError && e.status === 400) return `Enter whole days from 1 to ${SLA_MAX_DAYS}, or leave a field empty.`;
  return "We could not confirm that the change was saved. Reload to check before trying again.";
}
