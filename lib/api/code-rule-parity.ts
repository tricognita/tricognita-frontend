import { ApiError, apiGet } from "./client";

/**
 * Infrastructure-code rule parity (GET /api/code/rule-parity). Mirrors API/codescan/parity.go.
 */

export const CODE_RULE_PARITY_PATH = "/api/code/rule-parity";

export type RuleParityStatus = "matched" | "no_cloud_check" | "unknown";

export interface CodeRuleParityEntry {
  rule_id: string;
  title: string;
  resource_types: string[];
  /** The cloud check for the same setting, or "none". */
  native_check: string;
  native_checks?: string[];
  check_by_type?: Record<string, string>;
  tricognita_control: string;
  control_by_type?: Record<string, string>;
  cloud_reads_more?: boolean;
  reason?: string;
}

export interface CodeRuleParityResponse {
  rules: CodeRuleParityEntry[];
  summary: { total: number; mapped: number; unmapped: number; with_control: number };
}

export interface RuleParitySummary {
  total: number;
  matched: number;
  noCloudCheck: number;
  unknown: number;
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isOptStr = (v: unknown): boolean => v === undefined || v === null || isStr(v);

const isStrMap = (v: unknown): boolean => v === undefined || (isObj(v) && Object.values(v).every(isStr));
const isStrs = (v: unknown): boolean => Array.isArray(v) && v.every(isStr);
const isCount = (v: unknown): boolean => typeof v === "number" && Number.isInteger(v) && v >= 0;

/** Validates GET /api/code/rule-parity. Returns a short reason string when unusable. */
export function validateCodeRuleParity(body: unknown): string | null {
  if (!isObj(body)) return "not an object";
  if (!Array.isArray(body.rules)) return "missing rules";
  for (const r of body.rules) {
    if (
      !isObj(r) ||
      !isStr(r.rule_id) ||
      !r.rule_id.trim() ||
      ![r.title, r.native_check, r.tricognita_control].every(isStr) ||
      !isStrs(r.resource_types) ||
      (r.native_checks !== undefined && !isStrs(r.native_checks)) ||
      !isStrMap(r.check_by_type) ||
      !isStrMap(r.control_by_type) ||
      (r.cloud_reads_more !== undefined && typeof r.cloud_reads_more !== "boolean") ||
      !isOptStr(r.reason)
    ) {
      return "malformed rule parity entry";
    }
  }
  const s = body.summary;
  if (!isObj(s) || ![s.total, s.mapped, s.unmapped, s.with_control].every(isCount)) return "malformed summary";
  return null;
}

export function parseCodeRuleParity(body: unknown): CodeRuleParityResponse {
  const problem = validateCodeRuleParity(body);
  if (problem) throw new ApiError(502, `Code rule parity: incomplete answer (${problem})`);
  return body as CodeRuleParityResponse;
}

export async function fetchCodeRuleParity(path = CODE_RULE_PARITY_PATH): Promise<CodeRuleParityResponse> {
  return parseCodeRuleParity(await apiGet<unknown>(path, "Code rule parity"));
}

/** The cloud checks for a rule, without the "none" marker. */
export function ruleCloudChecks(r: Pick<CodeRuleParityEntry, "native_check" | "native_checks" | "check_by_type">): string[] {
  const all = [r.native_check, ...(r.native_checks ?? []), ...Object.values(r.check_by_type ?? {})].map((c) => c.trim());
  return [...new Set(all.filter((c) => c !== "" && c !== "none"))];
}

/** A rule counts as matched only when the API names a cloud check for it. */
export function ruleParityStatus(r: Pick<CodeRuleParityEntry, "native_check" | "native_checks" | "check_by_type">): RuleParityStatus {
  if (ruleCloudChecks(r).length > 0) return "matched";
  return r.native_check === "none" ? "no_cloud_check" : "unknown";
}

export function ruleParitySummary(rules: readonly CodeRuleParityEntry[]): RuleParitySummary {
  let matched = 0;
  let noCloudCheck = 0;
  let unknown = 0;
  for (const r of rules) {
    const st = ruleParityStatus(r);
    if (st === "matched") matched++;
    else if (st === "no_cloud_check") noCloudCheck++;
    else unknown++;
  }
  return { total: rules.length, matched, noCloudCheck, unknown };
}

export function filterRuleParity(
  rules: readonly CodeRuleParityEntry[],
  filter: "all" | RuleParityStatus,
  query: string,
): CodeRuleParityEntry[] {
  const q = query.trim().toLowerCase();
  return rules.filter((r) => {
    if (filter !== "all" && ruleParityStatus(r) !== filter) return false;
    if (!q) return true;
    const hay = [r.rule_id, r.title, ...r.resource_types, ...ruleCloudChecks(r), r.tricognita_control, r.reason]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
}

export function formatParityReason(reason?: string): string {
  const trimmed = typeof reason === "string" ? reason.trim() : "";
  return trimmed || "No reason was given.";
}
