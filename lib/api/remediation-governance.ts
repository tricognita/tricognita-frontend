import { canDo } from "@/lib/rbac";
import { roleMayCallApi } from "@/lib/api-authz";
import type { Role } from "@/lib/auth";
import type { KillSwitchDTO, MaintenanceWindowDTO, RemediationMode, RemediationPolicyDTO } from "./dto/remediation-governance";

/**
 * Remediation governance (ADR-003): GET/POST /api/remediation/policies and /kill-switch.
 *
 * The plan, validate and shape functions are what the BFF routes run; the fetch functions at the end are what the
 * page runs. The Go API decides every request again. The tenant comes only from the session: nothing here reads one.
 */

export type GovernancePlan = { ok: true; path: string; body?: string } | { ok: false; status: number; error: string; message?: string };

const POLICIES = "/api/remediation/policies";
const KILL_SWITCH = "/api/remediation/kill-switch";

/** Mirrors killSwitchAcctRe: an AWS account number, or an Azure subscription id. */
export const ACCOUNT_ID = /^(\d{12}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;
const POLICY_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ACTION = /^[A-Za-z0-9._:/@-]{1,128}$/;
const MODES: RemediationMode[] = ["MANUAL", "APPROVAL_BASED", "AUTONOMOUS"];

const forbidden: GovernancePlan = { ok: false, status: 403, error: "forbidden" };
const bad = (message: string): GovernancePlan => ({ ok: false, status: 400, error: "invalid_request", message });

const mayRead = (role: string | null | undefined, path: string) => roleMayCallApi(role as Role, path, "GET");

export const planPolicyList = (role: string | null | undefined): GovernancePlan =>
  mayRead(role, POLICIES) ? { ok: true, path: POLICIES } : forbidden;

export const planKillSwitchList = (role: string | null | undefined): GovernancePlan =>
  mayRead(role, KILL_SWITCH) ? { ok: true, path: KILL_SWITCH } : forbidden;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isInt = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

function parseObject(text: string): Obj | null {
  try {
    const v: unknown = JSON.parse(text);
    return isObj(v) ? v : null;
  } catch {
    return null;
  }
}

function knownZone(tz: unknown): tz is string {
  if (!isStr(tz) || tz === "" || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The window with only its four fields, or null when policy.Validate would refuse it. */
function cleanWindow(w: unknown): MaintenanceWindowDTO | null {
  if (!isObj(w)) return null;
  const { tz, days, start, end } = w;
  if (!knownZone(tz) || !Array.isArray(days) || days.length === 0 || days.length > 7 || !days.every((d) => isInt(d, 0, 6))) return null;
  if (!isInt(start, 0, 1439) || !isInt(end, 0, 1440) || start === end) return null;
  return { tz, days: days as number[], start, end };
}

export function planPolicyCreate(role: string | null | undefined, text: string, now: Date = new Date()): GovernancePlan {
  if (!canDo(role as Role, "manageRemediationPolicy")) return forbidden;
  const b = parseObject(text);
  if (!b) return bad("A JSON object is required.");
  const { policyId, level, mode, approvals, windows, expiresAt, disabled, approvalTtlMinutes } = b;
  if (!isStr(policyId) || !POLICY_ID.test(policyId)) return bad("policyId must be 1-64 characters of a-z 0-9 . _ -");
  if (level !== "tenant" && level !== "account" && level !== "action") {
    return bad("level must be tenant, account or action. Environment and resource group rules are not available yet.");
  }
  // Refused rather than dropped: without its narrowing field the policy would cover more than was asked for.
  if (b.environment || b.resourceGroup) return bad("Environment and resource group rules are not available yet.");
  const accountId = b.accountId ?? "";
  const action = b.action ?? "";
  if (!isStr(accountId) || (accountId !== "" && !ACCOUNT_ID.test(accountId))) return bad("accountId must be a cloud account id.");
  if (!isStr(action) || (action !== "" && !ACTION.test(action))) return bad("action is not a valid action name.");
  if (level === "tenant" && (accountId || action)) return bad("An organisation rule names no account or action.");
  if (level === "account" && (!accountId || action)) return bad("An account rule names an account and no action.");
  if (level === "action" && !action) return bad("An action rule names an action.");
  if (!MODES.includes(mode as RemediationMode)) return bad("mode must be MANUAL, APPROVAL_BASED or AUTONOMOUS.");
  if (!isInt(approvals, 0, 5)) return bad("approvals must be a whole number from 0 to 5.");
  if (approvalTtlMinutes !== undefined && approvalTtlMinutes !== 0 && !isInt(approvalTtlMinutes, 5, 10080)) {
    return bad("approvalTtlMinutes must be from 5 to 10080.");
  }
  let cleaned: MaintenanceWindowDTO[] | undefined;
  if (windows !== undefined && windows !== null) {
    if (!Array.isArray(windows) || windows.length > 14) return bad("windows must be a list of at most 14.");
    const all = windows.map(cleanWindow);
    if (all.includes(null)) return bad("A window needs a known time zone, at least one day, and different start and end times.");
    cleaned = all as MaintenanceWindowDTO[];
  }
  if (expiresAt !== undefined && expiresAt !== null && !(isStr(expiresAt) && Date.parse(expiresAt) > now.getTime())) {
    return bad("expiresAt must be a date in the future.");
  }
  if (disabled !== undefined && typeof disabled !== "boolean") return bad("disabled must be true or false.");
  // Undefined values are left out by JSON.stringify.
  const body = {
    policyId, level, accountId: accountId || undefined, action: action || undefined, mode, approvals,
    approvalTtlMinutes, windows: cleaned, expiresAt: expiresAt ?? undefined, disabled,
  };
  return { ok: true, path: POLICIES, body: JSON.stringify(body) };
}

export function planKillSwitchSet(role: string | null | undefined, text: string): GovernancePlan {
  if (!canDo(role as Role, "operateKillSwitch")) return forbidden;
  const b = parseObject(text);
  if (!b || typeof b.engaged !== "boolean") return bad("engaged (true or false) is required.");
  const accountId = b.accountId ?? "";
  const reason = b.reason ?? "";
  if (!isStr(accountId) || (accountId !== "" && !ACCOUNT_ID.test(accountId))) {
    return bad("accountId must be a cloud account id, or empty for the whole organisation.");
  }
  if (!isStr(reason)) return bad("reason must be text.");
  if (b.engaged && !reason.trim()) return bad("A reason is required to stop fixes.");
  return { ok: true, path: KILL_SWITCH, body: JSON.stringify({ accountId, engaged: b.engaged, reason: reason.trim() }) };
}

// ─── Responses ───────────────────────────────────────────────────────────────

const POLICY_STRINGS = ["policyId", "level", "accountId", "environment", "resourceGroup", "action", "mode"] as const;
const POLICY_FIELDS = [...POLICY_STRINGS, "version", "approvals", "windows", "expiresAt", "disabled", "approvalTtlMinutes", "createdBy", "createdAt"] as const;
const SWITCH_FIELDS = ["accountId", "engaged", "actor", "reason", "updatedAt"] as const;

const pick = (o: Obj, fields: readonly string[]): Obj => Object.fromEntries(fields.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

const isWindow = (w: unknown) =>
  isObj(w) && isStr(w.tz) && Array.isArray(w.days) && w.days.every((d) => typeof d === "number") && typeof w.start === "number" && typeof w.end === "number";

const isPolicy = (p: unknown) =>
  isObj(p) && POLICY_STRINGS.every((k) => isStr(p[k])) && typeof p.version === "number" && typeof p.approvals === "number" &&
  typeof p.disabled === "boolean" && (p.windows === null || (Array.isArray(p.windows) && p.windows.every(isWindow)));

const isSwitch = (s: unknown) =>
  isObj(s) && isStr(s.accountId) && typeof s.engaged === "boolean" && isStr(s.actor) && isStr(s.reason) && isStr(s.updatedAt);

export const validatePolicies = (b: unknown): string | null =>
  isObj(b) && Array.isArray(b.policies) && b.policies.every(isPolicy) ? null : "unreadable policy list";

export const validateKillSwitches = (b: unknown): string | null =>
  isObj(b) && Array.isArray(b.switches) && b.switches.every(isSwitch) ? null : "unreadable kill switch list";

/** Only the listed fields reach the browser. Call after validatePolicies. */
export function shapePolicies(b: unknown): { policies: RemediationPolicyDTO[] } {
  return {
    policies: (b as { policies: Obj[] }).policies.map((p) => {
      const out = pick(p, POLICY_FIELDS);
      if (Array.isArray(out.windows)) out.windows = (out.windows as Obj[]).map((w) => pick(w, ["tz", "days", "start", "end"]));
      return out as unknown as RemediationPolicyDTO;
    }),
  };
}

export function shapeKillSwitches(b: unknown): { switches: KillSwitchDTO[] } {
  return { switches: (b as { switches: Obj[] }).switches.map((s) => pick(s, SWITCH_FIELDS) as unknown as KillSwitchDTO) };
}

// ─── Browser ─────────────────────────────────────────────────────────────────

/** What a failed call means. `write` decides whether there was a change whose result matters. */
export function governanceProblem(status: number, detail: string | undefined, write: boolean): string {
  const nothing = write ? " Nothing was changed." : "";
  if (status === 401) return `Your session has ended. Sign in again.${nothing}`;
  if (status === 403 && detail === "mfa_required") {
    return "This needs a sign-in that used your authenticator code. Sign out, sign in again with the code, and retry. Nothing was changed.";
  }
  if (status === 403) return `Your role is not allowed to do this.${nothing}`;
  if (status === 404) return `This service was not found on the server.${nothing}`;
  if (status === 409) return "Someone else saved this policy first. Reload, check their version, then retry.";
  if (status === 503) return `The service is unavailable, possibly because the audit record could not be saved.${nothing} Try again later.`;
  if (status === 400 && detail) return `Refused: ${detail}${nothing}`;
  return write
    ? `The result is unknown (${detail ?? status}): the change may or may not have been made. Reload before retrying.`
    : `It could not be loaded (${detail ?? status}).`;
}

async function call(path: string, body?: unknown): Promise<unknown> {
  const write = body !== undefined;
  let res: Response;
  try {
    res = await fetch(path, {
      method: write ? "POST" : "GET",
      credentials: "same-origin",
      headers: { Accept: "application/json", ...(write ? { "Content-Type": "application/json" } : {}) },
      ...(write ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new Error(governanceProblem(0, "no connection", write));
  }
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const e = isObj(json) ? json : {};
    // 4xx from the BFF's own checks carries the sentence in `message`; the Go API carries it in `error`.
    const detail = isStr(e.message) && res.status === 400 ? e.message : isStr(e.error) ? e.error : undefined;
    throw new Error(governanceProblem(res.status, detail, write));
  }
  return json;
}

export async function fetchPolicies(): Promise<RemediationPolicyDTO[]> {
  const body = await call(POLICIES);
  if (validatePolicies(body)) throw new Error("The server's answer could not be read.");
  return shapePolicies(body).policies;
}

export async function fetchKillSwitches(): Promise<KillSwitchDTO[]> {
  const body = await call(KILL_SWITCH);
  if (validateKillSwitches(body)) throw new Error("The server's answer could not be read.");
  return shapeKillSwitches(body).switches;
}

export async function createPolicy(input: object): Promise<number> {
  const body = await call(POLICIES, input);
  if (!isObj(body) || typeof body.version !== "number") throw new Error("The save was not confirmed. Reload to see the current policies.");
  return body.version;
}

export async function setKillSwitch(accountId: string, engaged: boolean, reason: string): Promise<void> {
  const body = await call(KILL_SWITCH, { accountId, engaged, reason });
  if (!isObj(body) || body.engaged !== engaged) throw new Error("The change was not confirmed. Reload to see the current state.");
}
