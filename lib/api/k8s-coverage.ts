import { ApiError, apiGet } from "./client";

/**
 * Kubernetes benchmark coverage (GET /api/k8s/coverage, API/k8s/benchmarks.go).
 * Reports each benchmark with its version, which controls are checked by which rule,
 * which are listed as not covered, and every scanner rule (workload and RBAC).
 */

export const K8S_COVERAGE_PATH = "/api/k8s/coverage";

const KNOWN_SEVERITIES = ["critical", "high", "medium", "low", "informational"];

export interface CoveredSection {
  section: string;
  summary: string;
  rule_ids: string[];
}

export interface NotCoveredEntry {
  section: string;
  summary: string;
  status: string;
}

export interface BenchmarkDocument {
  name: string;
  version: string;
  covered: CoveredSection[];
  not_covered: NotCoveredEntry[];
}

export interface RuleCoverage {
  rule_id: string;
  title: string;
  severity: string;
  scope: string; // workload | rbac
  cis_kubernetes?: string[];
  cis_eks?: string[];
  nsa_cisa?: string[];
  note?: string;
}

export interface BenchmarkCoverage {
  documents: BenchmarkDocument[];
  rules: RuleCoverage[];
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isStrArray = (v: unknown): v is string[] => Array.isArray(v) && v.every(isStr);
const isOptionalStrArray = (v: unknown): boolean => v === undefined || v === null || isStrArray(v);

/** Validates the GET /api/k8s/coverage body; returns a short reason string when unusable. */
export function validateK8sCoverage(body: unknown): string | null {
  if (!isObj(body)) return "not an object";
  if (!Array.isArray(body.documents)) return "missing documents";
  if (!Array.isArray(body.rules)) return "missing rules";

  for (const doc of body.documents) {
    if (!isObj(doc) || !isStr(doc.name) || !doc.name.trim() || !isStr(doc.version) || !doc.version.trim()) {
      return "malformed benchmark document";
    }
    if (!Array.isArray(doc.covered)) return "missing covered sections";
    for (const sec of doc.covered) {
      if (!isObj(sec) || !isStr(sec.section) || !isStr(sec.summary) || !isStrArray(sec.rule_ids)) {
        return "malformed covered section";
      }
    }
    if (!Array.isArray(doc.not_covered)) return "missing not_covered sections";
    for (const entry of doc.not_covered) {
      if (!isObj(entry) || !isStr(entry.section) || !isStr(entry.summary) || !isStr(entry.status)) {
        return "malformed not_covered entry";
      }
    }
  }

  for (const rule of body.rules) {
    if (
      !isObj(rule) ||
      !isStr(rule.rule_id) || !rule.rule_id.trim() ||
      !isStr(rule.title) ||
      !isStr(rule.severity) ||
      !isStr(rule.scope) ||
      !isOptionalStrArray(rule.cis_kubernetes) ||
      !isOptionalStrArray(rule.cis_eks) ||
      !isOptionalStrArray(rule.nsa_cisa) ||
      (rule.note !== undefined && rule.note !== null && !isStr(rule.note))
    ) {
      return "malformed rule coverage entry";
    }
  }
  return null;
}

export function parseK8sCoverage(body: unknown): BenchmarkCoverage {
  const problem = validateK8sCoverage(body);
  if (problem) throw new ApiError(502, `Kubernetes benchmark coverage: incomplete answer (${problem})`);
  const b = body as BenchmarkCoverage;
  return {
    documents: b.documents.map((doc) => ({
      name: doc.name,
      version: doc.version,
      covered: doc.covered.map((sec) => ({
        section: sec.section,
        summary: sec.summary,
        rule_ids: [...sec.rule_ids],
      })),
      not_covered: doc.not_covered.map((entry) => ({
        section: entry.section,
        summary: entry.summary,
        status: entry.status,
      })),
    })),
    rules: b.rules.map((r) => ({
      rule_id: r.rule_id,
      title: r.title,
      severity: r.severity,
      scope: r.scope,
      ...(Array.isArray(r.cis_kubernetes) ? { cis_kubernetes: [...r.cis_kubernetes] } : {}),
      ...(Array.isArray(r.cis_eks) ? { cis_eks: [...r.cis_eks] } : {}),
      ...(Array.isArray(r.nsa_cisa) ? { nsa_cisa: [...r.nsa_cisa] } : {}),
      ...(typeof r.note === "string" && r.note ? { note: r.note } : {}),
    })),
  };
}

export async function fetchK8sCoverage(path = K8S_COVERAGE_PATH): Promise<BenchmarkCoverage> {
  return parseK8sCoverage(await apiGet<unknown>(path, "Kubernetes benchmark coverage"));
}

/** True when a rule's own note states that it only checks part of a control. */
export function isPartialRuleNote(note?: string): boolean {
  return typeof note === "string" && /\bpartial\b|\bonly\b/i.test(note);
}

/** Derives whether a covered section is checked fully by its rule(s) or only partly. */
export function sectionCoverageState(
  section: CoveredSection,
  doc: BenchmarkDocument,
  rulesById: Map<string, RuleCoverage>,
): { status: "checked" | "partial"; notes: string[] } {
  const notes: string[] = [];
  let partial = false;
  for (const id of section.rule_ids) {
    const rule = rulesById.get(id);
    if (!rule?.note) continue;
    if (isPartialRuleNote(rule.note)) {
      partial = true;
      notes.push(`${id}: ${rule.note}`);
    }
  }
  const lower = section.section.toLowerCase();
  const hasPartialUncovered = doc.not_covered.some(
    (entry) => entry.section.toLowerCase() === `${lower} (partial)`,
  );
  if (hasPartialUncovered) partial = true;
  return { status: partial ? "partial" : "checked", notes };
}

export function formatScope(scope: string): string {
  if (scope === "workload") return "Workloads";
  if (scope === "rbac") return "Access rights (RBAC)";
  return "Unknown";
}

export function formatRuleSeverity(severity: string): string {
  const s = severity.toLowerCase();
  return KNOWN_SEVERITIES.includes(s) ? s : "unknown";
}
