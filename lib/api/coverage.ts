import { apiGet } from "./client";
import { fetchCoverage, fetchScans, reasonText, type Coverage, type Scan } from "./scans";

/** What was checked, what was not and why: per part of the product, and per connected account. */

export interface CoveredPart { name: string; from: string; accountsAssessed: number; accountsPartly: number; accountsTotal: number; asOf: string | null }

/** The parts the API reports, in plain words: what each is, and what stands behind it. */
const PARTS: Record<string, [string, string]> = {
  CSPM: ["Cloud settings", "The checks of every scan."],
  CWPP: ["Compute workloads", "Settings of servers, containers and functions. There is no agent inside them."],
  CIEM: ["Identities and permissions", "Settings of users, roles and policies."],
  DSPM: ["Data stores", "Settings of storage and databases. What they hold is known only where data was classified."],
  KSPM: ["Kubernetes", "Settings of EKS clusters."],
  "Attack Path": ["Attack paths", "Needs a complete scan by the built-in engine."],
  "Sec Graph": ["Security graph", "Needs a complete scan by the built-in engine."],
  "Vuln Mgmt": ["Vulnerabilities", "Vulnerability checks among the scan checks."],
  "Threat Det": ["Threat detection", "Whether detection services are on, and what they report."],
  CDR: ["Live events", "Only events that your systems send. Nothing is watched live."],
  Drift: ["Changes since the last check", "Needs at least two checks of the same thing."],
  "Asset Disc": ["Asset inventory", "Resources found by the built-in engine."],
};

export function parseParts(body: unknown): CoveredPart[] {
  const rows = (body as { capabilities?: unknown } | null)?.capabilities;
  const bad = () => new Error("The coverage could not be read.");
  if (!Array.isArray(rows) || rows.length === 0) throw bad();
  return rows.map((r: Record<string, unknown> | null) => {
    const [assessed, total] = [r?.accounts_assessed, r?.accounts_total];
    if (!r || typeof r.capability !== "string" || !Number.isInteger(assessed) || !Number.isInteger(total) || (assessed as number) < 0 || (assessed as number) > (total as number)) throw bad();
    const [name, from] = PARTS[r.capability] ?? [r.capability, typeof r.summary === "string" ? r.summary : ""];
    return { name, from, accountsAssessed: assessed as number, accountsPartly: Number.isInteger(r.accounts_partly) ? (r.accounts_partly as number) : 0, accountsTotal: total as number, asOf: typeof r.as_of === "string" ? r.as_of : null };
  });
}

/** "yes" needs every connected account; anything unknown is never "yes". */
export function partState(p: CoveredPart): { label: string; intent: "success" | "warning" | "neutral" } {
  if (p.accountsTotal === 0) return { label: "No account connected", intent: "neutral" };
  if (p.accountsAssessed === 0 && p.accountsPartly > 0) return { label: "Partly assessed", intent: "warning" };
  if (p.accountsAssessed === 0) return { label: "Not assessed", intent: "warning" };
  if (p.accountsAssessed < p.accountsTotal) return { label: `Partly: ${p.accountsAssessed} of ${p.accountsTotal} accounts`, intent: "warning" };
  return { label: "Assessed", intent: "success" };
}

export const PARTS_PATH = "/api/cloud/cnapp/summary";
export const fetchParts = async (path: string) => parseParts(await apiGet<unknown>(path, "Coverage"));

// ── Per account ─────────────────────────────────────────────────────────────

export interface Reason { text: string; checks: number }
export interface AccountCoverage {
  key: string;
  accountId: string;
  /** The latest completed scan of this account by one engine; null when none is known. */
  scan: Scan | null;
  /** A later scan that did not finish, so the result is older than the last attempt. */
  laterFailure: Scan | null;
  /** null when the record of its checks could not be read. */
  checks: { total: number; withResult: number; reasons: Reason[] } | null;
}

const RESULT = new Set(["PASS", "FAIL", "MUTED"]);

/** Checks with a result, and for the others the reasons in plain words with how many checks each explains. */
export function summariseChecks(c: Coverage): AccountCoverage["checks"] {
  if (c.checks.length === 0) return null; // an empty record says nothing about what was checked
  const reasons = new Map<string, number>();
  let withResult = 0;
  for (const e of c.checks) {
    if (RESULT.has(e.verdict)) { withResult++; continue; }
    const text = reasonText(e.reason, e.verdict) || "No reason was given.";
    reasons.set(text, (reasons.get(text) ?? 0) + 1);
  }
  const total = Math.max(c.expected, c.checks.length);
  if (total > c.checks.length) reasons.set("Nothing was recorded for these checks.", total - c.checks.length);
  return { total, withResult, reasons: [...reasons].map(([text, checks]) => ({ text, checks })).sort((a, b) => b.checks - a.checks) };
}

/** The latest completed scan per account and engine, and every connected account that has none. Simulated scans are not results. */
export function latestScans(scans: Scan[], accountIds: string[]): Array<Omit<AccountCoverage, "checks">> {
  const newest = [...scans].filter((s) => s.cloudAccountId && !s.simulated).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const rows = new Map<string, Omit<AccountCoverage, "checks">>();
  const failed = new Map<string, Scan>();
  for (const s of newest) {
    const key = `${s.cloudAccountId}|${s.engine}`;
    if (rows.has(key)) continue;
    if (s.status === "completed") rows.set(key, { key, accountId: s.cloudAccountId, scan: s, laterFailure: failed.get(key) ?? null });
    else if ((s.status === "failed" || s.status === "dead") && !failed.has(key)) failed.set(key, s);
  }
  for (const [key, s] of failed) if (!rows.has(key)) rows.set(key, { key, accountId: s.cloudAccountId, scan: null, laterFailure: s });
  const seen = new Set([...rows.values()].map((r) => r.accountId));
  for (const id of accountIds) if (!seen.has(id)) rows.set(id, { key: id, accountId: id, scan: null, laterFailure: null });
  return [...rows.values()];
}

/** One request per scan: more accounts than this are listed without their checks. */
export const MAX_READ = 20;

export async function fetchAccountCoverage(accountIds: string[]): Promise<{ rows: AccountCoverage[]; olderScans: boolean }> {
  const page = await fetchScans({ limit: 100 });
  const latest = latestScans(page.scans, accountIds);
  const read = new Set(latest.filter((r) => r.scan).slice(0, MAX_READ).map((r) => r.key));
  const rows = await Promise.all(latest.map(async (r) => ({
    ...r,
    checks: r.scan && read.has(r.key) ? await fetchCoverage(r.scan.id).then(summariseChecks, () => null) : null,
  })));
  return { rows, olderScans: page.nextCursor !== null };
}
