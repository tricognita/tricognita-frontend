import { ApiError, apiGet } from "./client";

/**
 * One list of open problems from every source: GET /api/cloud/problems
 *   ?source=&severity=&connection_id=&cursor=&limit=
 *
 * Mirrors API/unified_problems.go. Order and priority come from the API and are never recomputed here. A source that
 * was not checked, or only partly, is never shown as clear.
 */

export const PROBLEMS_PATH = "/api/cloud/problems";
export const PROBLEMS_PAGE_SIZE = 50;
export const PROBLEM_SOURCES = ["cloud", "vulnerability", "code", "kubernetes", "threat"] as const;
export type ProblemSource = (typeof PROBLEM_SOURCES)[number];
export const PROBLEM_SEVERITIES = ["critical", "high", "medium", "low", "informational"] as const;
export type ProblemSeverity = (typeof PROBLEM_SEVERITIES)[number];

export interface ProblemPriority {
  score: number;
  tier: number;
  reasons: string[];
  not_known: string[];
}

export interface Problem {
  source: string;
  id: string;
  link_kind: string;
  link_id?: string;
  title: string;
  severity: string;
  resource: string;
  connection_id: string | null;
  first_seen_at: string;
  last_seen_at: string;
  rule_id: string;
  control_id?: string;
  simulated: boolean | null;
  priority: ProblemPriority;
  also_found_by?: string[];
}

export interface ProblemSourceState {
  source: string;
  state: string;
  open_count: number;
  truncated?: boolean;
  reasons?: string[];
  note?: string;
}

export interface ProblemsPage {
  problems: Problem[];
  next_cursor: string | null;
  counts: {
    total: number;
    deduplicated_removed: number;
    filtered_total: number;
    by_source: Record<string, number>;
    by_severity: Record<string, number>;
  };
  sources: ProblemSourceState[];
  truncated: boolean;
}

type Wire = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURSOR = /^[A-Za-z0-9_-]{1,1000}$/;
const isObj = (v: unknown): v is Wire => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const isStrs = (v: unknown): v is string[] => Array.isArray(v) && v.every(isStr);
const isOpt = (v: unknown, ok: (x: unknown) => boolean) => v === undefined || ok(v);
const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const isCounts = (v: unknown) => isObj(v) && Object.values(v).every(isCount);

function validProblem(p: unknown): boolean {
  return (
    isObj(p) &&
    [p.source, p.id, p.link_kind].every((v) => isStr(v) && v !== "") &&
    [p.title, p.severity, p.resource, p.first_seen_at, p.last_seen_at, p.rule_id].every(isStr) &&
    isOpt(p.link_id, isStr) &&
    isOpt(p.control_id, isStr) &&
    (p.connection_id === null || isStr(p.connection_id)) &&
    (p.simulated === null || isBool(p.simulated)) &&
    isOpt(p.also_found_by, isStrs) &&
    isObj(p.priority) &&
    isCount(p.priority.score) &&
    isCount(p.priority.tier) &&
    isStrs(p.priority.reasons) &&
    isStrs(p.priority.not_known)
  );
}

/** Validates GET /api/cloud/problems. Returns a short reason when unusable, else null. */
export function validateProblems(body: unknown): string | null {
  if (!isObj(body)) return "not an object";
  if (!Array.isArray(body.problems) || !body.problems.every(validProblem)) return "malformed problems";
  if (body.next_cursor !== null && !isStr(body.next_cursor)) return "malformed next_cursor";
  const c = body.counts;
  if (
    !isObj(c) ||
    ![c.total, c.deduplicated_removed, c.filtered_total].every(isCount) ||
    !isCounts(c.by_source) ||
    !isCounts(c.by_severity)
  ) {
    return "malformed counts";
  }
  // Without the source states an empty list would look like an all-clear.
  if (
    !Array.isArray(body.sources) ||
    body.sources.length === 0 ||
    !body.sources.every(
      (s) =>
        isObj(s) && isStr(s.source) && s.source !== "" && isStr(s.state) && s.state !== "" && isCount(s.open_count) &&
        isOpt(s.truncated, isBool) && isOpt(s.reasons, isStrs) && isOpt(s.note, isStr),
    )
  ) {
    return "malformed sources";
  }
  if (!isBool(body.truncated)) return "malformed truncated flag";
  return null;
}

export type ProblemsPlan = { ok: true; path: string } | { ok: false; message: string };

/** Keeps only the filters the API knows, and refuses values it would refuse. */
export function planProblemsRequest(search: string): ProblemsPlan {
  const params = new URLSearchParams(search);
  const out = new URLSearchParams();
  for (const [key, allowed] of [["source", PROBLEM_SOURCES], ["severity", PROBLEM_SEVERITIES]] as const) {
    for (const raw of new Set(params.getAll(key).map((v) => v.trim().toLowerCase()))) {
      if (!(allowed as readonly string[]).includes(raw)) return { ok: false, message: `${key} is not a known value` };
      out.append(key, raw);
    }
  }
  const conn = params.get("connection_id")?.trim() ?? "";
  if (conn) {
    if (!UUID.test(conn)) return { ok: false, message: "connection_id must be a uuid" };
    out.set("connection_id", conn.toLowerCase());
  }
  const limit = params.get("limit")?.trim() ?? "";
  if (limit) {
    if (!/^\d{1,3}$/.test(limit) || Number(limit) < 1 || Number(limit) > 100) {
      return { ok: false, message: "limit must be an integer from 1 to 100" };
    }
    out.set("limit", String(Number(limit)));
  }
  const cursor = params.get("cursor")?.trim() ?? "";
  if (cursor) {
    if (!CURSOR.test(cursor)) return { ok: false, message: "cursor is invalid" };
    out.set("cursor", cursor);
  }
  return { ok: true, path: out.size ? `${PROBLEMS_PATH}?${out}` : PROBLEMS_PATH };
}

export interface ProblemFilters {
  source?: string | null;
  severity?: string | null;
  connectionId?: string | null;
}

export function problemsPath(f: ProblemFilters, cursor: string | null): string {
  const p = new URLSearchParams();
  if (f.source) p.set("source", f.source);
  if (f.severity) p.set("severity", f.severity);
  if (f.connectionId) p.set("connection_id", f.connectionId);
  p.set("limit", String(PROBLEMS_PAGE_SIZE));
  if (cursor) p.set("cursor", cursor);
  return `${PROBLEMS_PATH}?${p}`;
}

export async function fetchProblems(path: string): Promise<ProblemsPage> {
  const body = await apiGet<unknown>(path, "problems");
  const problem = validateProblems(body);
  if (problem) throw new ApiError(502, `problems: incomplete answer (${problem})`);
  return body as ProblemsPage;
}

const SOURCE_LABEL: Record<string, string> = {
  cloud: "Cloud checks",
  vulnerability: "Vulnerabilities",
  code: "Code",
  kubernetes: "Kubernetes",
  threat: "Threats",
};
export const problemSourceLabel = (s: string): string => SOURCE_LABEL[s] ?? s.replaceAll("_", " ");

/** Where the problem opens. An unknown kind gets no link rather than a wrong one. */
export function problemHref(p: Pick<Problem, "link_kind" | "link_id">): string | null {
  const id = p.link_id ? encodeURIComponent(p.link_id) : "";
  switch (p.link_kind) {
    case "finding":
    case "vulnerability":
      return id ? `/dashboard/findings/${id}` : null;
    case "code_scan":
      return id ? `/dashboard/code-security/${id}` : null;
    case "threat_detection":
      return id ? `/dashboard/threats/${id}` : null;
    case "k8s_finding":
      return "/dashboard/kubernetes";
    default:
      return null;
  }
}

const REASON: Record<string, string> = {
  sev_critical: "critical severity",
  sev_high: "high severity",
  sev_medium: "medium severity",
  sev_low: "low severity",
  sev_informational: "for information only",
  sev_unknown: "severity not known",
  known_exploited: "attackers are known to use it",
  in_kev: "on the US government list of exploited weaknesses",
  epss_high: "likely to be attacked soon",
  internet_reachable: "can be reached from the internet",
  internet_path_unconfirmed: "the route from the internet is not confirmed",
  privileged_identity: "concerns an identity with administrator rights",
  privileged_identity_unknown: "the identity may have administrator rights",
};
const NOT_KNOWN: Record<string, string> = {
  exploit_status: "whether attackers use it",
  kev: "whether it is on the list of exploited weaknesses",
  epss: "how likely an attack is",
  internet_reachable: "whether the internet can reach it",
  privileged_identity: "whether an administrator identity is involved",
};
const words = (map: Record<string, string>, code: string) => map[code] ?? code.replaceAll("_", " ");
export const priorityReasonText = (code: string): string => words(REASON, code);
export const priorityNotKnownText = (code: string): string => words(NOT_KNOWN, code);

const SOURCE_REASON: Record<string, string> = {
  source_read_truncated: "there are more problems than could be read",
  no_completed_scan: "no scan has finished yet",
  connection_never_scanned: "at least one connected account was never scanned",
  has_not_assessed_findings: "some checks could not be completed",
  inspector_not_run: "Amazon Inspector results have not been read",
  inspector_no_answer: "Amazon Inspector gave no answer, or its last results are more than 7 days old",
  inspector_gaps: "Amazon Inspector does not cover everything",
  too_many_code_sources: "there are more code sources than could be read",
  no_code_scans: "no code has been scanned yet",
  scan_not_assessed: "a code scan could not be completed",
  scan_partial: "a code scan was only partly completed",
  scan_truncated: "a code scan was cut short",
  unknown_at_deployment: "some values are only known when the code is deployed",
  no_clean_run_log: "uploaded files without problems leave no record",
  threat_sources_not_collected: "no activity records have been read yet",
  threat_source_not_assessed: "some activity records could not be read completely",
  threat_source_not_subscribed: "a detection service is not switched on",
  partial_export: "a cluster did not send every kind of object",
  cluster_out_of_date: "a cluster has not reported for 48 hours",
};
export const problemSourceReasonText = (code: string): string => words(SOURCE_REASON, code);

/** Only a completely checked source is green. Any unknown state is shown as not known. */
export function problemSourceDisplay(s: Pick<ProblemSourceState, "state" | "truncated">): {
  label: string;
  intent: "success" | "warning" | "neutral";
} {
  switch (s.state) {
    case "assessed":
      return s.truncated ? { label: "Partly checked", intent: "warning" } : { label: "Checked", intent: "success" };
    case "partial":
      return { label: "Partly checked", intent: "warning" };
    case "not_run":
      return { label: "Not checked yet", intent: "neutral" };
    case "not_assessed":
      return { label: "Could not be checked", intent: "warning" };
    default:
      return { label: "Not known", intent: "neutral" };
  }
}

/** Words for an empty list. "Nothing open" is only said when every shown source was completely checked. */
export function emptyProblemsText(page: Pick<ProblemsPage, "sources" | "truncated">, filters: ProblemFilters): {
  title: string;
  description: string;
} {
  const shown = filters.source ? page.sources.filter((s) => s.source === filters.source) : page.sources;
  const gaps = shown.filter((s) => problemSourceDisplay(s).intent !== "success");
  if (page.truncated || shown.length === 0 || gaps.length > 0) {
    return {
      title: "No problems listed",
      description: `This is not an all-clear. Not completely checked: ${gaps.map((s) => problemSourceLabel(s.source)).join(", ") || "part of the list"}.`,
    };
  }
  if (filters.severity || filters.connectionId) {
    return { title: "No matching problems", description: "Nothing open matches these filters. Clear them to see everything." };
  }
  return { title: "No open problems", description: "Every source shown here was checked and nothing is open." };
}
