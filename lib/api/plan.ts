import { ApiError, apiGet } from "./client";

/** The organisation's plan and use as the API has them. Nothing is filled in: a gap is an error, not a default plan. */

export interface PlanUse { used: number; /** null when there is no limit. */ limit: number | null }
export interface PlanView {
  plan: string;
  status: string;
  /** False when the limits are shown but not applied. */
  enforced: boolean;
  members: PlanUse;
  accounts: PlanUse;
  scansThisMonth: number;
}

const bad = () => new Error("The plan could not be read.");
const whole = (v: unknown): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw bad();
  return v;
};
const amount = (v: unknown): PlanUse => {
  const o = (v ?? {}) as { used?: unknown; limit?: unknown };
  return { used: whole(o.used), limit: o.limit === -1 ? null : whole(o.limit) };
};

export function parsePlan(body: unknown): PlanView {
  const answer = body as { live?: Record<string, unknown> | null; live_refused?: boolean } | null;
  if (answer?.live_refused === true) throw new ApiError(403, "not authorised to read your plan");
  const l = answer?.live;
  if (!l || typeof l.plan !== "string" || !l.plan || typeof l.status !== "string" || typeof l.enforced !== "boolean") throw bad();
  const u = (l.usage ?? {}) as Record<string, unknown>;
  return { plan: l.plan, status: l.status, enforced: l.enforced, members: amount(u.team_members), accounts: amount(u.cloud_accounts), scansThisMonth: whole(u.scans_this_month) };
}

export const PLAN_PATH = "/api/usage";
export const fetchPlan = async (path: string) => parsePlan(await apiGet<unknown>(path, "Your plan"));

const word = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ");
export const planName = word;
export const statusName = word;

export function limitText(u: PlanUse, enforced: boolean): string {
  if (u.limit === null) return "No limit.";
  if (!enforced) return `The plan includes ${u.limit}. This limit is not applied at present.`;
  if (u.used >= u.limit) return `The limit is ${u.limit}, so no more can be added.`;
  return `The limit is ${u.limit}.`;
}
