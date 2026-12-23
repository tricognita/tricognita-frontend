import type { KillSwitchDTO, MaintenanceWindowDTO, RemediationPolicyDTO } from "../dto/remediation-governance";

/** What the governance page shows and sends. Pure: no fetch, no React. */

export type Loaded<T> = { kind: "loading" } | { kind: "unknown"; message: string } | { kind: "known"; items: T[] };

/** An error wins over data kept from an earlier load: that data is no longer known to be true. */
export function loadState<T>(data: T[] | undefined, error: Error | undefined): Loaded<T> {
  if (error) return { kind: "unknown", message: error.message };
  return data ? { kind: "known", items: data } : { kind: "loading" };
}

export function switchState(s: Loaded<KillSwitchDTO>, accountId: string): "on" | "off" | "unknown" {
  if (s.kind !== "known") return "unknown";
  return s.items.some((k) => k.accountId === accountId && k.engaged) ? "on" : "off";
}

export function policyStatus(p: RemediationPolicyDTO, now: Date): "Active" | "Disabled" | "Expired" {
  if (p.disabled) return "Disabled";
  return p.expiresAt && Date.parse(p.expiresAt) <= now.getTime() ? "Expired" : "Active";
}

export const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const pad = (n: number) => String(n).padStart(2, "0");
const clock = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

export function describeWindow(w: MaintenanceWindowDTO): string {
  const nextDay = w.end <= w.start ? " next day" : "";
  return `${w.days.map((d) => DAY_NAMES[d] ?? "?").join(", ")} ${clock(w.start)}–${clock(w.end)}${nextDay} (${w.tz})`;
}

export interface PolicyForm {
  level: "tenant" | "account" | "action";
  accountId: string;
  action: string;
  mode: "MANUAL" | "APPROVAL_BASED";
  approvals: number;
  ttlMinutes: string;
  windowOn: boolean;
  tz: string;
  days: number[];
  start: string;
  end: string;
  /** datetime-local value, in the browser's time zone; "" for no expiry */
  expires: string;
  disabled: boolean;
}

export const blankPolicyForm = (): PolicyForm => ({
  level: "tenant", accountId: "", action: "", mode: "APPROVAL_BASED", approvals: 1, ttlMinutes: "",
  windowOn: false, tz: "UTC", days: [], start: "22:00", end: "23:00", expires: "", disabled: false,
});

/** The levels this page can write. Environment and resource group rules wait for founder decision D-13. */
export const editable = (p: RemediationPolicyDTO) =>
  (p.level === "tenant" || p.level === "account" || p.level === "action") && !p.environment && !p.resourceGroup &&
  // the editor holds one window; saving a new version of more would silently remove the others
  (p.windows?.length ?? 0) <= 1;

function toLocalInput(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formFromPolicy(p: RemediationPolicyDTO): PolicyForm {
  const w = p.windows?.[0];
  return {
    ...blankPolicyForm(),
    level: p.level as PolicyForm["level"],
    accountId: p.accountId,
    action: p.action,
    mode: p.mode === "MANUAL" ? "MANUAL" : "APPROVAL_BASED",
    approvals: Math.min(5, Math.max(1, p.approvals)),
    ttlMinutes: p.approvalTtlMinutes ? String(p.approvalTtlMinutes) : "",
    ...(w ? { windowOn: true, tz: w.tz, days: [...w.days], start: clock(w.start), end: clock(w.end) } : {}),
    expires: toLocalInput(p.expiresAt),
    disabled: p.disabled,
  };
}

export interface PolicyInput {
  policyId: string;
  level: PolicyForm["level"];
  accountId?: string;
  action?: string;
  mode: PolicyForm["mode"];
  approvals: number;
  approvalTtlMinutes?: number;
  windows: MaintenanceWindowDTO[];
  expiresAt?: string;
  disabled: boolean;
}

const minutes = (hhmm: string): number | null => {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/**
 * The request body for one new policy version. `base` is the policy being replaced: it keeps its id and scope.
 * Without it the scope must be new, so a rule is never replaced by a form that was not filled from it.
 */
export function buildPolicyInput(
  f: PolicyForm,
  current: RemediationPolicyDTO[],
  base?: RemediationPolicyDTO,
): { ok: true; input: PolicyInput } | { ok: false; error: string } {
  const no = (error: string) => ({ ok: false as const, error });
  const accountId = f.level === "tenant" ? "" : f.accountId.trim();
  const action = f.level === "action" ? f.action : "";
  if (f.level === "account" && !accountId) return no("Enter the cloud account id.");
  if (f.level === "action" && !action) return no("Choose an action.");

  const sameScope = (p: RemediationPolicyDTO) =>
    p.level === f.level && p.accountId === accountId && p.action === action && !p.environment && !p.resourceGroup;
  let policyId: string;
  if (base) {
    if (!sameScope(base)) return no("A new version keeps the same scope. Add a new policy for a different one.");
    policyId = base.policyId;
  } else {
    if (current.some(sameScope)) return no("This scope already has a policy. Use “New version” on it.");
    const stem = (f.level === "tenant" ? "tenant" : [f.level, action, accountId].filter(Boolean).join("-")).toLowerCase();
    const taken = new Set(current.map((p) => p.policyId));
    policyId = stem.slice(0, 64);
    for (let n = 2; taken.has(policyId); n++) policyId = `${stem.slice(0, 60)}-${n}`;
  }

  const ttl = f.ttlMinutes.trim();
  if (ttl && !/^\d+$/.test(ttl)) return no("Approval validity is a whole number of minutes.");
  const windows: MaintenanceWindowDTO[] = [];
  if (f.windowOn) {
    const start = minutes(f.start);
    const end = minutes(f.end);
    if (f.days.length === 0) return no("Choose at least one day for the window.");
    if (start === null || end === null || start === end) return no("Give the window two different times.");
    windows.push({ tz: f.tz.trim(), days: [...f.days].sort((a, b) => a - b), start, end });
  }
  const expires = f.expires ? new Date(f.expires) : null;
  if (expires && Number.isNaN(expires.getTime())) return no("The expiry date is not valid.");

  return {
    ok: true,
    input: {
      policyId,
      level: f.level,
      ...(accountId ? { accountId } : {}),
      ...(action ? { action } : {}),
      mode: f.mode,
      approvals: f.mode === "MANUAL" ? 0 : f.approvals,
      ...(ttl ? { approvalTtlMinutes: Number(ttl) } : {}),
      windows,
      ...(expires ? { expiresAt: expires.toISOString() } : {}),
      disabled: f.disabled,
    },
  };
}
