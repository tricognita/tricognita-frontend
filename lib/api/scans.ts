import { isNotImplemented } from "@/lib/data/types";
import { csvCell } from "@/lib/export-findings";
import { ApiError, apiGet, apiSend, isAbortError } from "./client";
import { tryRefreshOnce } from "@/lib/session-refresh";
import { gatedFetch } from "./retry-gate";

/**
 * Extended scans (INTEGRATION_CONTRACT.md sections 0b and 4): the browser's typed path to /api/scans and
 * /api/engines through the BFF.
 *
 * The honesty rules live here, in one place, so no screen can get them wrong:
 *   - only PASS is ever "passing". MUTED is a muted FAIL, MANUAL "needs review", NOT_ASSESSED and ERROR say why;
 *   - an API without scanning (404 on /api/scans) is "not enabled on this environment", never an error and never an
 *     empty history;
 *   - a scan the screen stopped watching is "still running", never a result.
 *
 * The pure helpers at the bottom (query and body validation, response completeness) are shared with the BFF routes
 * in app/api/scans/** so the browser and the server apply the same rules.
 */

// ── Vocabulary ──────────────────────────────────────────────────────────────

export const VERDICTS = ["PASS", "FAIL", "NOT_ASSESSED", "ERROR", "MUTED", "MANUAL"] as const;
export type Verdict = (typeof VERDICTS)[number];
/** A verdict this client does not know. Shown as unrecognised, never as passing. */
export type VerdictOrUnknown = Verdict | "UNKNOWN";

export const SEVERITIES = ["critical", "high", "medium", "low", "informational"] as const;
export type ScanSeverity = (typeof SEVERITIES)[number];

export const SCAN_STATUSES = ["queued", "running", "cancel_requested", "completed", "failed", "cancelled", "dead"] as const;
export type ScanStatus = (typeof SCAN_STATUSES)[number] | "unknown";

const TERMINAL: ReadonlySet<string> = new Set(["completed", "failed", "cancelled", "dead"]);
export const isTerminal = (s: ScanStatus): boolean => TERMINAL.has(s);

export type Intent = "neutral" | "success" | "warning" | "danger" | "info";

export const STATUS_LABEL: Record<ScanStatus, string> = {
  queued: "Queued",
  running: "Running",
  cancel_requested: "Cancelling",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  dead: "Failed after retries",
  unknown: "Unknown",
};
export const STATUS_INTENT: Record<ScanStatus, Intent> = {
  queued: "info",
  running: "info",
  cancel_requested: "warning",
  completed: "success",
  failed: "danger",
  cancelled: "neutral",
  dead: "danger",
  unknown: "warning",
};

export interface VerdictDisplay {
  label: string;
  intent: Intent;
  /** True for PASS alone. Nothing else may be rendered or counted as passing. */
  passing: boolean;
  /** The reason must be shown next to the verdict, not hidden in a tooltip. */
  reasonProminent: boolean;
  /** One line that says what the verdict means. */
  meaning: string;
}

export const VERDICT_DISPLAY: Record<VerdictOrUnknown, VerdictDisplay> = {
  PASS: { label: "Pass", intent: "success", passing: true, reasonProminent: false, meaning: "The check ran and the resource passed." },
  FAIL: { label: "Fail", intent: "danger", passing: false, reasonProminent: false, meaning: "The check ran and the resource failed." },
  MUTED: {
    label: "Fail (muted)",
    intent: "warning",
    passing: false,
    reasonProminent: true,
    meaning: "A failure that has been muted. It still counts as a failure for the mapped control.",
  },
  MANUAL: {
    label: "Needs review",
    intent: "info",
    passing: false,
    reasonProminent: true,
    meaning: "This check cannot be decided automatically. Someone has to review it.",
  },
  NOT_ASSESSED: {
    label: "Not assessed",
    intent: "warning",
    passing: false,
    reasonProminent: true,
    meaning: "No result exists for this check, so it is not a pass.",
  },
  ERROR: {
    label: "Error",
    intent: "danger",
    passing: false,
    reasonProminent: true,
    meaning: "The scanner failed, so this check has no result.",
  },
  UNKNOWN: {
    label: "Unrecognised result",
    intent: "warning",
    passing: false,
    reasonProminent: true,
    meaning: "The API returned a verdict this page does not recognise. Treat it as not passing.",
  },
};

/** Plain-language text for a NOT_ASSESSED / ERROR / MUTED / MANUAL reason. Never says or implies "passed". */
export function reasonText(reason: string | null | undefined, verdict?: VerdictOrUnknown): string {
  const r = (reason ?? "").trim();
  if (r === "no_output") return "The scanner returned no result for this check.";
  if (r === "not_executed") return "This check was not run in this scan.";
  if (r === "no_resources_in_scope")
    return "No resources of this type were found in the scanned scope, so nothing was checked. This is not a pass.";
  if (r === "scanner_failed") return "The scanner failed or timed out before finishing, so this check has no result.";
  const perm = /^permission_denied\s*:\s*(.+)$/.exec(r);
  if (perm) {
    const service = perm[1].slice(0, 80);
    return `Tricognita's read-only role was refused access to ${service}. Grant read access to it and scan again.`;
  }
  if (r === "permission_denied") return "Tricognita's read-only role was refused access. Grant read access and scan again.";
  if (r === "") {
    if (verdict === "MUTED") return "Muted failure. It still counts as a failure.";
    if (verdict === "MANUAL") return "Needs a person to review it.";
    if (verdict === "NOT_ASSESSED") return "No reason was given. It is not a pass.";
    if (verdict === "ERROR") return "No reason was given. The check has no result.";
    return "";
  }
  return `Reason given: ${r.slice(0, 200)}`;
}

export type ProviderStatus = "available" | "beta" | "not_validated" | "unknown";
export const PROVIDER_STATUS_LABEL: Record<ProviderStatus, string> = {
  available: "Available",
  beta: "Beta",
  not_validated: "Not validated",
  unknown: "Status unknown",
};
export const PROVIDER_STATUS_TEXT: Record<ProviderStatus, string> = {
  available: "Tested against a real account.",
  beta: "Tested against a real account; still in beta.",
  not_validated:
    "Not yet tested against a real account. Results may be incomplete; check the coverage tab before relying on them.",
  unknown: "The API did not say whether this provider has been tested. Treat it as not validated.",
};

// ── Types ───────────────────────────────────────────────────────────────────

export interface ScanSummary {
  pass: number;
  fail: number;
  notAssessed: number;
  error: number;
  muted: number;
  manual: number;
}

export interface Scan {
  id: string;
  status: ScanStatus;
  engine: string;
  engineVersion: string;
  provider: string;
  cloudAccountId: string;
  attempt: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  requestedBy: string;
  /** null when the API gave no summary (for example while queued). Never filled in with zeros. */
  summary: ScanSummary | null;
  error: string | null;
  /** 0-100 while running, when the API reports it. */
  progress: number | null;
  cancelRequested: boolean;
  /** True when the results are an offline replay, not a real cloud assessment. Never shown as a real result. */
  simulated: boolean;
}

export interface ScanPage {
  scans: Scan[];
  nextCursor: string | null;
}

/** One engine-neutral result (`tricognita.result/v1`, contract section 0b). */
export interface ScanResult {
  /** True when this result came from a simulated (offline replay) run. */
  simulated: boolean;
  engine: string;
  engineVersion: string;
  /** The engine's own check id. Secondary detail only: product logic keys on ruleId / tricognitaControl. */
  engineCheckId: string;
  /** Tricognita rule id (TR-…); null means the engine check is not catalogued ("Unmapped rule"), still shown. */
  ruleId: string | null;
  /** Only a well-formed TC-… id; anything else is null. */
  tricognitaControl: string | null;
  provider: string;
  service: string;
  severity: string;
  verdict: VerdictOrUnknown;
  reason: string | null;
  /** The underlying verdict of a MUTED result. */
  mutedStatus: "PASS" | "FAIL" | null;
  resource: { uid: string; name: string; type: string; region: string; accountId: string };
  title: string;
  remediationText: string;
  /** Only an http(s) URL; anything else is dropped. */
  remediationUrl: string | null;
  frameworks: string[];
  observedAt: string;
}

/** The identifier a reader sees first: the Tricognita rule, else the control, else "Unmapped rule". */
export function primaryId(r: Pick<ScanResult, "ruleId" | "tricognitaControl">): { text: string; unmapped: boolean } {
  if (r.ruleId) return { text: r.ruleId, unmapped: false };
  if (r.tricognitaControl) return { text: r.tricognitaControl, unmapped: false };
  return { text: "Unmapped rule", unmapped: true };
}

export interface ResultsPage {
  results: ScanResult[];
  nextCursor: string | null;
}

export interface CoverageEntry {
  checkId: string;
  verdict: VerdictOrUnknown;
  reason: string | null;
}
export interface Coverage {
  checks: CoverageEntry[];
  /** Counts by verdict as the API gave them; computed from `checks` when the API gave none. */
  counts: Record<string, number>;
  expected: number;
}

export interface EngineProvider {
  provider: string;
  status: ProviderStatus;
  checks: number;
  frameworks: string[];
}
export interface Engine {
  engine: string;
  version: string;
  providers: EngineProvider[];
}

// ── Adapters (tolerant of shape, strict about meaning) ──────────────────────

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const strOrNull = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

export function toVerdict(v: unknown): VerdictOrUnknown {
  const s = typeof v === "string" ? v.toUpperCase() : "";
  return (VERDICTS as readonly string[]).includes(s) ? (s as Verdict) : "UNKNOWN";
}

function toStatus(v: unknown): ScanStatus {
  const s = typeof v === "string" ? v.toLowerCase() : "";
  return (SCAN_STATUSES as readonly string[]).includes(s) ? (s as ScanStatus) : "unknown";
}

export function safeHttpUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 2048) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

const CONTROL_ID = /^TC-[A-Z0-9]+(?:-[A-Z0-9]+)*$/;
export const controlHref = (id: string | null): string | null =>
  id && CONTROL_ID.test(id) ? `/dashboard/controls/${encodeURIComponent(id)}` : null;

function adaptSummary(v: unknown): ScanSummary | null {
  if (!isObj(v)) return null;
  return {
    pass: num(v.pass),
    fail: num(v.fail),
    notAssessed: num(v.not_assessed),
    error: num(v.error),
    muted: num(v.muted),
    manual: num(v.manual),
  };
}

export const SIMULATED_SUFFIX = "+simulated";

/** Simulated when the API says so, or when the engine version carries the "+simulated" suffix. Either one is enough. */
export function isSimulated(flag: unknown, engineVersion: unknown): boolean {
  return flag === true || (typeof engineVersion === "string" && engineVersion.endsWith(SIMULATED_SUFFIX));
}

export const SIMULATED_LABEL = "Simulated";
export const SIMULATED_TEXT =
  "Simulated results: replayed offline for testing. They are not an assessment of a real cloud account and must not be used as one.";

/** The product never names the underlying scanner. Whatever engine id the API reports, the UI says "Extended scan engine". */
export const ENGINE_DISPLAY_NAME = "Extended scan engine";

export function adaptScan(v: unknown): Scan | null {
  if (!isObj(v)) return null;
  const id = str(v.id) || str(v.scan_id);
  if (!id) return null;
  const status = toStatus(v.status);
  const p = v.progress;
  return {
    id,
    status,
    engine: str(v.engine),
    engineVersion: str(v.engine_version),
    provider: str(v.provider),
    cloudAccountId: str(v.cloud_account_id),
    attempt: num(v.attempt),
    createdAt: str(v.created_at),
    startedAt: strOrNull(v.started_at),
    finishedAt: strOrNull(v.finished_at),
    requestedBy: str(v.requested_by),
    summary: adaptSummary(v.summary),
    error: strOrNull(v.error),
    progress: typeof p === "number" && Number.isFinite(p) ? Math.max(0, Math.min(100, Math.round(p))) : null,
    cancelRequested: v.cancel_requested === true || status === "cancel_requested",
    simulated: isSimulated(v.simulated, v.engine_version),
  };
}

/** The list of rows from `key`, or a bare array. */
function rowsOf(b: unknown, ...keys: string[]): unknown[] | null {
  if (Array.isArray(b)) return b;
  if (!isObj(b)) return null;
  for (const k of keys) if (Array.isArray(b[k])) return b[k] as unknown[];
  return null;
}
const cursorOf = (b: unknown): string | null => (isObj(b) ? strOrNull(b.next_cursor) ?? strOrNull(b.nextCursor) : null);

export function adaptScanPage(b: unknown): ScanPage {
  const rows = rowsOf(b, "scans", "items") ?? [];
  return { scans: rows.map(adaptScan).filter((s): s is Scan => s !== null), nextCursor: cursorOf(b) };
}

const RULE_ID = /^TR-[A-Za-z0-9_.-]{1,200}$/;

export function adaptResult(v: unknown): ScanResult | null {
  if (!isObj(v)) return null;
  // engine_check_id is the contract name; check_id is accepted from the pre-0b prototype shape.
  const engineCheckId = str(v.engine_check_id) || str(v.check_id);
  const ruleRaw = strOrNull(v.rule_id);
  const ruleId = ruleRaw && RULE_ID.test(ruleRaw) ? ruleRaw : null;
  if (!engineCheckId && !ruleId) return null;
  const rem = isObj(v.remediation) ? v.remediation : {};
  const res = isObj(v.resource) ? v.resource : {};
  const tc = strOrNull(v.tricognita_control);
  const ms = typeof v.muted_status === "string" ? v.muted_status.toUpperCase() : "";
  return {
    simulated: isSimulated(v.simulated, v.engine_version),
    engine: str(v.engine),
    engineVersion: str(v.engine_version),
    engineCheckId,
    ruleId,
    tricognitaControl: tc && CONTROL_ID.test(tc) ? tc : null,
    provider: str(v.provider),
    service: str(v.service),
    severity: str(v.severity).toLowerCase(),
    verdict: toVerdict(v.verdict),
    reason: strOrNull(v.reason),
    mutedStatus: ms === "PASS" || ms === "FAIL" ? ms : null,
    resource: {
      uid: str(res.uid) || str(v.resource_uid),
      name: str(res.name) || str(v.resource_name),
      type: str(res.type),
      region: str(res.region) || str(v.region),
      accountId: str(res.account_id),
    },
    title: str(v.title),
    remediationText: str(rem.text),
    remediationUrl: safeHttpUrl(rem.url),
    frameworks: Array.isArray(v.frameworks) ? v.frameworks.filter((f): f is string => typeof f === "string") : [],
    observedAt: str(v.observed_at),
  };
}

export function adaptResultsPage(b: unknown): ResultsPage {
  const rows = rowsOf(b, "results", "items") ?? [];
  return { results: rows.map(adaptResult).filter((r): r is ScanResult => r !== null), nextCursor: cursorOf(b) };
}

export function adaptCoverage(b: unknown): Coverage {
  const rows = rowsOf(b, "checks", "expected", "coverage") ?? [];
  const checks: CoverageEntry[] = [];
  for (const r of rows) {
    if (!isObj(r) || !str(r.check_id)) continue;
    checks.push({ checkId: str(r.check_id), verdict: toVerdict(r.verdict), reason: strOrNull(r.reason) });
  }
  const given = isObj(b) && isObj(b.counts) ? b.counts : null;
  const counts: Record<string, number> = {};
  if (given) {
    for (const [k, v] of Object.entries(given)) if (typeof v === "number") counts[k.toLowerCase()] = num(v);
  } else {
    for (const c of checks) counts[c.verdict.toLowerCase()] = (counts[c.verdict.toLowerCase()] ?? 0) + 1;
  }
  const expected = isObj(b) && typeof b.expected_total === "number" ? num(b.expected_total) : counts.expected ?? checks.length;
  return { checks, counts, expected };
}

function toProviderStatus(v: unknown): ProviderStatus {
  return v === "available" || v === "beta" || v === "not_validated" ? v : "unknown";
}

export function adaptEngines(b: unknown): Engine[] {
  const rows = rowsOf(b, "engines") ?? [];
  const out: Engine[] = [];
  for (const e of rows) {
    if (!isObj(e) || !str(e.engine)) continue;
    const providers = Array.isArray(e.providers)
      ? e.providers.filter(isObj).filter((p) => str(p.provider)).map((p) => ({
          provider: str(p.provider).toLowerCase(),
          status: toProviderStatus(p.status),
          checks: num(p.checks),
          frameworks: Array.isArray(p.frameworks) ? p.frameworks.filter((f): f is string => typeof f === "string") : [],
        }))
      : [];
    out.push({ engine: str(e.engine), version: str(e.version), providers });
  }
  return out;
}

// ── Display helpers ─────────────────────────────────────────────────────────

export interface ResultDisplay extends VerdictDisplay {
  reasonText: string;
}

export function describeResult(r: Pick<ScanResult, "verdict" | "reason"> & { mutedStatus?: "PASS" | "FAIL" | null }): ResultDisplay {
  const d = VERDICT_DISPLAY[r.verdict];
  if (r.verdict === "MUTED" && r.mutedStatus === "PASS") {
    // Muted over an underlying pass: still not counted or shown as a pass from this screen.
    return { ...d, label: "Muted", intent: "neutral", meaning: "Muted by your organisation. Not counted as a pass.", reasonText: reasonText(r.reason, r.verdict) };
  }
  return { ...d, reasonText: reasonText(r.reason, r.verdict) };
}

/** The summary rows in the order a reader needs them. Passing is the count of PASS alone. */
export function summaryRows(s: ScanSummary): Array<{ verdict: Verdict; label: string; count: number; intent: Intent }> {
  const rows: Array<[Verdict, number]> = [
    ["FAIL", s.fail],
    ["MUTED", s.muted],
    ["ERROR", s.error],
    ["NOT_ASSESSED", s.notAssessed],
    ["MANUAL", s.manual],
    ["PASS", s.pass],
  ];
  return rows.map(([v, count]) => ({ verdict: v, label: VERDICT_DISPLAY[v].label, count, intent: VERDICT_DISPLAY[v].intent }));
}

/** Plain-language unit note for the scan result cards: they count results (one per check per resource), not checks. */
export function resultUnitsNote(s: ScanSummary, cov: Pick<Coverage, "counts" | "expected"> | null): string {
  const results = s.pass + s.fail + s.muted + s.error + s.notAssessed + s.manual;
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  let t = `These cards count results: one per check per resource (${plural(results, "result")} in total), so one check can account for many results.`;
  if (cov && cov.expected > 0) {
    const f = cov.counts.fail ?? 0;
    t += ` The Coverage tab counts checks instead: ${plural(cov.expected, "check")} expected, ${f} with at least one failed result.`;
  }
  return t;
}

/** True only when every check that was expected actually ran and passed. A summary with no rows is not clean. */
export function isCleanPass(s: ScanSummary | null): boolean {
  if (!s) return false;
  return s.pass > 0 && s.fail + s.muted + s.error + s.notAssessed + s.manual === 0;
}

/** Account provider ("AWS") → API provider ("aws"). */
export const apiProvider = (p: string): string => p.toLowerCase();

// ── Not-enabled detection ───────────────────────────────────────────────────

/** True when the error means the API does not serve scanning (an older API answers 404). */
export function isScansNotEnabled(e: unknown): boolean {
  return isNotImplemented(e) || (e instanceof ApiError && e.status === 404);
}

// ── Calls ───────────────────────────────────────────────────────────────────

export async function fetchScans(opts: { limit?: number; cursor?: string | null } = {}): Promise<ScanPage> {
  const qs = new URLSearchParams();
  if (opts.limit) qs.set("limit", String(opts.limit));
  if (opts.cursor) qs.set("cursor", opts.cursor);
  const q = qs.toString();
  return adaptScanPage(await apiGet<unknown>(`/api/scans${q ? `?${q}` : ""}`, "the scan history"));
}

export async function fetchScan(id: string): Promise<Scan> {
  const s = adaptScan(await apiGet<unknown>(`/api/scans/${encodeURIComponent(id)}`, "this scan"));
  if (!s) throw new ApiError(502, "this scan could not be read: the API's answer was incomplete");
  return s;
}

export interface ResultFilters {
  engine?: string;
  verdict?: Verdict | "";
  severity?: ScanSeverity | "";
  service?: string;
  framework?: string;
  q?: string;
}

export function resultsQueryString(f: ResultFilters, cursor?: string | null, limit?: number): string {
  const qs = new URLSearchParams();
  if (f.engine) qs.set("engine", f.engine);
  if (f.verdict) qs.set("verdict", f.verdict);
  if (f.severity) qs.set("severity", f.severity);
  if (f.service) qs.set("service", f.service);
  if (f.framework) qs.set("framework", f.framework);
  if (f.q && f.q.trim()) qs.set("q", f.q.trim());
  if (limit) qs.set("limit", String(limit));
  if (cursor) qs.set("cursor", cursor);
  return qs.toString();
}

export async function fetchResults(id: string, f: ResultFilters, cursor?: string | null, limit = 100): Promise<ResultsPage> {
  const q = resultsQueryString(f, cursor, limit);
  return adaptResultsPage(
    await apiGet<unknown>(`/api/scans/${encodeURIComponent(id)}/results${q ? `?${q}` : ""}`, "the scan results"),
  );
}

export async function fetchCoverage(id: string): Promise<Coverage> {
  return adaptCoverage(await apiGet<unknown>(`/api/scans/${encodeURIComponent(id)}/coverage`, "the scan coverage"));
}

export async function fetchEngines(): Promise<Engine[]> {
  return adaptEngines(await apiGet<unknown>("/api/engines", "the scanning engines"));
}

export interface StartScanInput {
  cloudAccountId: string;
  /** An engine name from /api/engines, only when the user picked one. Left out, the server chooses. */
  engine?: string;
  provider: string;
  checks?: string[];
  services?: string[];
  excludedChecks?: string[];
}

/**
 * Starts one scan, however many attempts it takes (the AUD-9 pattern): every attempt carries the same
 * Idempotency-Key, so a create that timed out after the API queued it is answered with that scan, not a second one.
 */
export async function startScan(
  input: StartScanInput,
  opts: { attempts?: number; sleep?: (ms: number) => Promise<void>; idempotencyKey?: string } = {},
): Promise<{ scanId: string; status: string }> {
  const idem = opts.idempotencyKey ?? `scan-${globalThis.crypto.randomUUID()}`;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const attempts = opts.attempts ?? 3;
  const body: Record<string, unknown> = {
    cloud_account_id: input.cloudAccountId,
    provider: apiProvider(input.provider),
  };
  if (input.engine) body.engine = input.engine;
  if (input.checks && input.checks.length > 0) body.checks = input.checks;
  if (input.services && input.services.length > 0) body.services = input.services;
  if (input.excludedChecks && input.excludedChecks.length > 0) body.excluded_checks = input.excludedChecks;
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await sleep(2_000 * i);
    try {
      const b = await apiSend<{ scan_id?: unknown; status?: unknown }>("POST", "/api/scans", "start this scan", body, {
        "Idempotency-Key": idem,
      });
      if (typeof b.scan_id !== "string" || !b.scan_id) throw new ApiError(502, "start this scan: the API did not return a scan id");
      return { scanId: b.scan_id, status: typeof b.status === "string" ? b.status : "queued" };
    } catch (e) {
      last = e;
      const retryable = e instanceof ApiError && (e.status === 0 || e.status === 409 || e.status >= 500);
      if (!retryable) throw e;
    }
  }
  throw last;
}

export async function cancelScan(id: string): Promise<void> {
  await apiSend<unknown>("POST", `/api/scans/${encodeURIComponent(id)}/cancel`, "cancel this scan", {});
}

// ── Polling ─────────────────────────────────────────────────────────────────

/** The worker's hard timeout is 30 minutes; the screen watches a little longer, then says it is still running. */
export const SCAN_POLL_LIMIT_MS = 35 * 60_000;
export const SCAN_POLL_INTERVAL_MS = 3_000;

export type PollOutcome =
  | { kind: "terminal"; scan: Scan }
  /** The screen stopped watching while the scan may still be working. Never a result. */
  | { kind: "still_running"; scan: Scan | null }
  /** The scan could no longer be read (404): the history is the place to look. Never a result. */
  | { kind: "unknown"; reason: string }
  | { kind: "stopped" };

export async function pollScan(
  id: string,
  opts: {
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    onUpdate?: (s: Scan) => void;
    signal?: AbortSignal;
    intervalMs?: number;
    limitMs?: number;
    load?: (id: string) => Promise<Scan>;
  } = {},
): Promise<PollOutcome> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const load = opts.load ?? fetchScan;
  const deadline = now() + (opts.limitMs ?? SCAN_POLL_LIMIT_MS);
  let last: Scan | null = null;
  while (now() < deadline) {
    await sleep(opts.intervalMs ?? SCAN_POLL_INTERVAL_MS);
    if (opts.signal?.aborted) return { kind: "stopped" };
    let s: Scan;
    try {
      s = await load(id);
    } catch (e) {
      if (opts.signal?.aborted) return { kind: "stopped" };
      if (isScansNotEnabled(e)) return { kind: "unknown", reason: "the scan's progress could no longer be read; check Extended scans for its result" };
      // A transient failure (unreachable, timeout, 5xx) while the scan continues is not a failed scan: keep asking.
      if (e instanceof ApiError && (e.status === 0 || e.status >= 500)) continue;
      throw e;
    }
    last = s;
    if (opts.signal?.aborted) return { kind: "stopped" };
    if (isTerminal(s.status)) return { kind: "terminal", scan: s };
    opts.onUpdate?.(s);
  }
  return { kind: "still_running", scan: last };
}

// ── Export ──────────────────────────────────────────────────────────────────

/** Minimal RFC 4180 reader: quoted fields, doubled quotes, CRLF or LF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
      continue;
    }
    if (c === '"' && cell === "") quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/**
 * The server's CSV is formula-injection safe by contract; this re-applies the same guard (lib/export-findings csvCell)
 * to every cell before the file reaches a spreadsheet, so a server regression cannot hand the user a live formula.
 * Idempotent: an already-guarded cell is unchanged.
 */
export function guardCsv(text: string): string {
  const rows = parseCsv(text);
  if (rows.length === 0) return "";
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export interface ScanExport {
  text: string;
  filename: string;
  type: string;
}

/** Downloads the server's export (all rows, no filter). An outage or an unreadable file is an error, never an empty file. */
export async function exportScan(id: string, format: "csv" | "json"): Promise<ScanExport> {
  const url = `/api/scans/${encodeURIComponent(id)}/export?format=${format}`;
  let res: Response;
  try {
    res = await gatedFetch(url, { credentials: "same-origin" });
    // The 15-minute access token may have expired while the page stayed open: refresh once and retry.
    // A 403 is a real refusal and is never retried.
    if (res.status === 401 && (await tryRefreshOnce())) res = await gatedFetch(url, { credentials: "same-origin" });
  } catch (cause) {
    if (isAbortError(cause)) throw cause; // a cancel, not an outage
    throw new ApiError(0, `the export could not be reached: ${String(cause)}`);
  }
  if (res.status === 404 || res.status === 501) throw new ApiError(404, "the export is not available for this scan");
  if (res.status === 401 || res.status === 403) throw new ApiError(res.status, "not authorised to export this scan");
  if (!res.ok) throw new ApiError(res.status, `the export failed (${res.status})`);
  const raw = await res.text();
  if (raw.trim() === "") throw new ApiError(502, "the export was empty, so nothing was downloaded");
  const stamp = new Date().toISOString().slice(0, 10);
  const base = `tricognita-scan-${id.slice(0, 8)}-${stamp}`;
  if (format === "csv") return { text: guardCsv(raw), filename: `${base}.csv`, type: "text/csv;charset=utf-8" };
  try {
    JSON.parse(raw);
  } catch {
    throw new ApiError(502, "the export could not be read, so nothing was downloaded");
  }
  return { text: raw, filename: `${base}.json`, type: "application/json" };
}

// ── Shared with the BFF routes: request validation and response completeness ─

export const SCAN_ID = /^[0-9a-fA-F-]{16,64}$/;
export const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{16,128}$/;
const CURSOR = /^[A-Za-z0-9_\-=.~]{1,512}$/;
const CHECK_ID = /^[A-Za-z0-9_.-]{1,160}$/;
const ENGINE = /^[a-z0-9_-]{1,32}$/;
const SERVICE = /^[A-Za-z0-9_.-]{1,64}$/;
const FRAMEWORK = /^[A-Za-z0-9 _.:()/-]{1,128}$/;
const PROVIDERS = new Set([
  "aws", "azure", "gcp", "kubernetes", "oraclecloud", "alibabacloud",
  "openstack", "github", "m365", "cloudflare", "okta", "vercel", "googleworkspace",
]);
export const MAX_CHECKS = 2000;

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

/** POST /api/scans body: {cloud_account_id, provider, engine?, checks?}. Without an engine the Go API chooses one. */
export function checkCreateBody(raw: string): Checked<string> {
  if (raw.length > 256 * 1024) return { ok: false, error: "payload_too_large" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "invalid_json" };
  }
  if (!isObj(parsed)) return { ok: false, error: "invalid_json" };
  const id = parsed.cloud_account_id;
  if (typeof id !== "string" || !SCAN_ID.test(id)) return { ok: false, error: "cloud_account_id_required" };
  if (parsed.engine !== undefined && (typeof parsed.engine !== "string" || !ENGINE.test(parsed.engine))) return { ok: false, error: "invalid_engine" };
  if (typeof parsed.provider !== "string" || !PROVIDERS.has(parsed.provider)) return { ok: false, error: "invalid_provider" };
  const clean: Record<string, unknown> = { cloud_account_id: id, provider: parsed.provider };
  if (parsed.engine !== undefined) clean.engine = parsed.engine;
  if (parsed.checks !== undefined) {
    const c = parsed.checks;
    if (!Array.isArray(c) || c.length > MAX_CHECKS || !c.every((x) => typeof x === "string" && CHECK_ID.test(x)))
      return { ok: false, error: "invalid_checks" };
    clean.checks = Array.from(new Set(c as string[]));
  }
  if (parsed.services !== undefined) {
    const s = parsed.services;
    if (!Array.isArray(s) || s.length > 200 || !s.every((x) => typeof x === "string" && CHECK_ID.test(x)))
      return { ok: false, error: "invalid_services" };
    clean.services = Array.from(new Set((s as string[]).map((v) => v.toLowerCase())));
  }
  if (parsed.excluded_checks !== undefined) {
    const ex = parsed.excluded_checks;
    if (!Array.isArray(ex) || ex.length > MAX_CHECKS || !ex.every((x) => typeof x === "string" && CHECK_ID.test(x)))
      return { ok: false, error: "invalid_excluded_checks" };
    clean.excluded_checks = Array.from(new Set(ex as string[]));
  }
  return { ok: true, value: JSON.stringify(clean) };
}

/** Idempotency-Key is required on create and passed through unchanged when well-formed. */
export function checkIdempotencyKey(v: string | null): Checked<string> {
  if (!v) return { ok: false, error: "idempotency_key_required" };
  if (!IDEMPOTENCY_KEY.test(v)) return { ok: false, error: "invalid_idempotency_key" };
  return { ok: true, value: v };
}

function checkLimit(sp: URLSearchParams, qs: URLSearchParams, max: number): string | null {
  const limit = sp.get("limit");
  if (limit === null || limit === "") return null;
  const n = Number(limit);
  if (!/^\d{1,4}$/.test(limit) || n < 1 || n > max) return "invalid_limit";
  qs.set("limit", String(n));
  return null;
}
function checkCursor(sp: URLSearchParams, qs: URLSearchParams): string | null {
  const c = sp.get("cursor");
  if (c === null || c === "") return null;
  if (!CURSOR.test(c)) return "invalid_cursor";
  qs.set("cursor", c);
  return null;
}

/** GET /api/scans query: limit (1-100) and cursor only. */
export function checkListQuery(sp: URLSearchParams): Checked<string> {
  const qs = new URLSearchParams();
  const bad = checkLimit(sp, qs, 100) ?? checkCursor(sp, qs);
  return bad ? { ok: false, error: bad } : { ok: true, value: qs.toString() };
}

/** GET /api/scans/{id}/results query: the documented filters (plus engine, contract section 0b), each re-validated; anything else is dropped. */
export function checkResultsQuery(sp: URLSearchParams): Checked<string> {
  const qs = new URLSearchParams();
  const engine = sp.get("engine");
  if (engine) {
    if (!ENGINE.test(engine)) return { ok: false, error: "invalid_engine" };
    qs.set("engine", engine);
  }
  const verdict = sp.get("verdict");
  if (verdict) {
    if (!(VERDICTS as readonly string[]).includes(verdict)) return { ok: false, error: "invalid_verdict" };
    qs.set("verdict", verdict);
  }
  const severity = sp.get("severity");
  if (severity) {
    if (!(SEVERITIES as readonly string[]).includes(severity)) return { ok: false, error: "invalid_severity" };
    qs.set("severity", severity);
  }
  const service = sp.get("service");
  if (service) {
    if (!SERVICE.test(service)) return { ok: false, error: "invalid_service" };
    qs.set("service", service);
  }
  const framework = sp.get("framework");
  if (framework) {
    if (!FRAMEWORK.test(framework)) return { ok: false, error: "invalid_framework" };
    qs.set("framework", framework);
  }
  const q = sp.get("q");
  if (q) {
    if (q.length > 200 || /[\u0000-\u001f\u007f]/.test(q)) return { ok: false, error: "invalid_q" };
    qs.set("q", q);
  }
  const bad = checkLimit(sp, qs, 500) ?? checkCursor(sp, qs);
  return bad ? { ok: false, error: bad } : { ok: true, value: qs.toString() };
}

export function checkExportFormat(sp: URLSearchParams): Checked<"csv" | "json"> {
  const f = sp.get("format") ?? "csv";
  return f === "csv" || f === "json" ? { ok: true, value: f } : { ok: false, error: "invalid_format" };
}

/** Response completeness checks used by the BFF's `validate`. A reason string means "do not relay as success". */
export const upstreamValidators = {
  created: (b: unknown) => (isObj(b) && typeof b.scan_id === "string" && b.scan_id !== "" && typeof b.status === "string" ? null : "missing scan id"),
  list: (b: unknown) => (rowsOf(b, "scans", "items") ? null : "missing scan list"),
  scan: (b: unknown) => (isObj(b) && typeof b.id === "string" && typeof b.status === "string" ? null : "missing scan status"),
  results: (b: unknown) => (rowsOf(b, "results", "items") ? null : "missing results list"),
  coverage: (b: unknown) => (rowsOf(b, "checks", "expected", "coverage") ? null : "missing coverage list"),
  engines: (b: unknown) => (rowsOf(b, "engines") ? null : "missing engine list"),
};

/** Full scan detail (who asked, raw engine error, scope, permission warnings) stays with the roles that run scans. */
export const SCAN_DETAIL_ROLES: readonly string[] = ["ADMIN", "SECOPS"];

const ACCOUNT_DIGITS = /(?<![0-9])[0-9]{12}(?![0-9])/g;
const ARN = /arn:aws[a-z-]*:[^\s"',;)]*/gi;
/** Masks 12-digit account numbers and ARNs in free text (a failed scan's error carries the engine's stderr tail). */
export const maskScanText = (s: string): string =>
  s.replace(ARN, "[resource]").replace(ACCOUNT_DIGITS, (d) => `••••${d.slice(-4)}`);

const SCAN_FIELDS = [
  "id", "status", "engine", "engine_version", "simulated", "provider", "cloud_account_id",
  "attempt", "progress", "cancel_requested", "created_at", "started_at", "finished_at", "summary",
] as const;

/**
 * Shapes GET /api/scans and /api/scans/{id} for the caller's role. Every role gets the scan's identity, state, timestamps and summary,
 * with labels and the error masked. Viewer-like roles get no person (requested_by), no scope snapshot, no
 * permission warnings and no raw error text.
 */
export function shapeScanList(body: unknown, role: string | null | undefined): unknown {
  const detail = !!role && SCAN_DETAIL_ROLES.includes(role);
  const shape = (s: unknown): unknown => {
    if (!isObj(s)) return s;
    const out: Record<string, unknown> = {};
    for (const k of SCAN_FIELDS) if (k in s) out[k] = s[k];
    for (const k of ["cloud_account_label", "account_label"] as const) {
      if (typeof s[k] === "string") out[k] = maskScanText(s[k] as string);
    }
    out.checks_count = Array.isArray(s.checks) ? s.checks.length : 0;
    const err = typeof s.error === "string" && s.error !== "" ? s.error : null;
    if (detail) {
      out.error = err === null ? null : maskScanText(err);
      if (Array.isArray(s.permission_warnings)) out.permission_warnings = s.permission_warnings.map((w) => (typeof w === "string" ? maskScanText(w) : w));
      if (typeof s.requested_by === "string") out.requested_by = s.requested_by;
    } else {
      out.error = err === null ? null : "The scan did not complete. An administrator can see the details.";
    }
    return out;
  };
  if (Array.isArray(body)) return body.map(shape);
  if (isObj(body) && Array.isArray(body.scans)) return { ...body, scans: body.scans.map(shape) };
  if (isObj(body) && Array.isArray(body.items)) return { ...body, items: body.items.map(shape) };
  return shape(body);
}
