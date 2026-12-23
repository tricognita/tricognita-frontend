import { fetchFindingsPage, frameworkLabels, remediationLines, type ApiFinding, type ApiFindingStatus, type FindingsPage } from "./current-findings";

/**
 * The legacy SOC, queue and findings-legacy pages, fed from the canonical findings API (`current_findings`,
 * W2) instead of the retired legacy `/api/findings` shape. This file only translates: every row is a persisted
 * finding the API returned, identifiers arrive already masked, and nothing is invented.
 *
 * - Not-assessed findings have no legacy status, so they are left out here (the canonical Findings page shows them).
 * - The canonical model has no risk score, so `risk_score` is null; pages rank by severity instead of a made-up number.
 * - Open findings are read page by page up to LEGACY_OPEN_CAP; resolved and suppressed up to one page each.
 *   `truncated` says when the list is not complete, and the summary counts always come from the API's own totals.
 */

export type LegacySeverity = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
export type LegacyStatus = "OPEN" | "RESOLVED" | "SUPPRESSED";

export interface LegacyFinding {
  id: string;
  rule_id: string;
  resource_id: string;
  resource_type: string;
  severity: LegacySeverity;
  /** 0 critical … 3 low (informational maps to LOW with rank 4, so it still sorts last). */
  severity_rank: number;
  status: LegacyStatus;
  title: string;
  description: string;
  remediation: string;
  frameworks: string[];
  mitre: string[];
  risk_score: null;
  created_at: string;
}

export interface LegacyFindingsResponse {
  findings: LegacyFinding[];
  summary: { total: number; critical: number; high: number; medium: number; low: number; open: number; resolved: number; suppressed: number };
  source: "current_findings";
  asOf: string | null;
  truncated: boolean;
}

/** SWR key for the legacy views (not a URL: the fetcher below makes the canonical requests). */
export const LEGACY_FINDINGS_KEY = "findings:legacy-views";
export const LEGACY_PAGE_LIMIT = 200;
export const LEGACY_OPEN_CAP = 1000;

const SEVERITY: Record<string, { label: LegacySeverity; rank: number }> = {
  critical: { label: "CRITICAL", rank: 0 },
  high: { label: "HIGH", rank: 1 },
  medium: { label: "MEDIUM", rank: 2 },
  low: { label: "LOW", rank: 3 },
  informational: { label: "LOW", rank: 4 },
};

const STATUS: Partial<Record<ApiFindingStatus, LegacyStatus>> = { open: "OPEN", fixed: "RESOLVED", excepted: "SUPPRESSED" };

export function toLegacyFinding(f: ApiFinding): LegacyFinding | null {
  const status = STATUS[f.status];
  if (!status) return null; // not_assessed
  const sev = SEVERITY[f.severity.toLowerCase()] ?? SEVERITY.low;
  return {
    id: f.id,
    rule_id: f.checkId,
    resource_id: f.resource.label || f.resource.id,
    resource_type: f.resource.type,
    severity: sev.label,
    severity_rank: sev.rank,
    status,
    title: f.title || f.checkId,
    description: f.reason,
    remediation: remediationLines(f.remediation).join("\n"),
    frameworks: frameworkLabels(f.frameworks),
    mitre: [],
    risk_score: null,
    created_at: f.firstSeenAt,
  };
}

type PageFetcher = (q: { status: ApiFindingStatus; limit: number; cursor?: string }) => Promise<FindingsPage>;

async function readStatus(fetchPage: PageFetcher, status: ApiFindingStatus, cap: number) {
  const rows: ApiFinding[] = [];
  let cursor: string | undefined;
  let first: FindingsPage | null = null;
  for (;;) {
    const page = await fetchPage({ status, limit: LEGACY_PAGE_LIMIT, cursor });
    first ??= page;
    rows.push(...page.findings);
    if (!page.nextCursor) return { rows, first, truncated: false };
    if (page.nextCursor === cursor) throw new Error("The findings API repeated a page.");
    if (rows.length >= cap) return { rows, first, truncated: true };
    cursor = page.nextCursor;
  }
}

/** Persisted findings for the legacy views. A failed request is an error (SWR shows it), never an empty list. */
export async function fetchLegacyFindings(fetchPage: PageFetcher = fetchFindingsPage): Promise<LegacyFindingsResponse> {
  const open = await readStatus(fetchPage, "open", LEGACY_OPEN_CAP);
  const fixed = await readStatus(fetchPage, "fixed", LEGACY_PAGE_LIMIT);
  const excepted = await readStatus(fetchPage, "excepted", LEGACY_PAGE_LIMIT);
  const findings = [...open.rows, ...fixed.rows, ...excepted.rows].map(toLegacyFinding).filter((f): f is LegacyFinding => f !== null);
  const counts = open.first!.counts;
  const bySev = (label: LegacySeverity) => findings.filter((f) => f.severity === label).length;
  const truncated = open.truncated || fixed.truncated || excepted.truncated;
  return {
    findings,
    summary: {
      total: counts.open + counts.fixed + counts.excepted,
      // severity totals are counted over the rows read; when truncated they are lower bounds (the page says so)
      critical: bySev("CRITICAL"),
      high: bySev("HIGH"),
      medium: bySev("MEDIUM"),
      low: bySev("LOW"),
      open: counts.open,
      resolved: counts.fixed,
      suppressed: counts.excepted,
    },
    source: "current_findings",
    asOf: open.first!.basis.asOf,
    truncated,
  };
}

/** Open findings at one severity, most severe first then newest: what the SOC and queue views list. */
export function openAt(findings: readonly LegacyFinding[], severity: LegacySeverity): LegacyFinding[] {
  return findings.filter((f) => f.status === "OPEN" && f.severity === severity);
}
