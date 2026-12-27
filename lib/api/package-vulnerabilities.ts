import { ApiError, apiGet } from "./client";
import type { ApiFinding } from "./current-findings";
import { validateAssigned, validateOwnership } from "./finding-ownership";
import { validateSla } from "./finding-sla";

/**
 * Package vulnerabilities by priority (GET /api/cloud/package-vulnerabilities). A value that nobody reported is
 * unknown: it is shown as such and never as "no" or zero. Which accounts were not read comes with every page.
 */

export interface VulnInput {
  /** yes, no, known or unknown; for the exposure: exposed or not_assessed. */
  value: string;
  score?: number;
  source?: string;
  as_of?: string;
  detail?: string;
}

export interface VulnPackage {
  name: string;
  installed?: string;
  fixed?: string;
}

export interface VulnDetail {
  id: string;
  packages: VulnPackage[];
  exploit: VulnInput;
  kev: VulnInput;
  epss: VulnInput;
  exposure: VulnInput;
  priority: 1 | 2 | 3;
  unknown: string[];
}

export type PackageVulnerability = ApiFinding & { vulnerability: VulnDetail };

export interface VulnAccount {
  id: string;
  ref: string;
  provider: string;
  state: "assessed" | "partly" | "not_assessed";
  reasons: string[];
  scanned_at: string | null;
}

export interface VulnPage {
  vulnerabilities: PackageVulnerability[];
  total: number;
  counts: Record<string, number>;
  accounts: VulnAccount[];
  next: number | null;
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isInput = (v: unknown) => isObj(v) && isStr(v.value) && (v.score === undefined || typeof v.score === "number");

function rowOk(r: unknown): boolean {
  if (!isObj(r) || !isStr(r.id) || !isStr(r.severity) || !isStr(r.firstSeenAt) || !isObj(r.resource) || !isObj(r.account)) return false;
  const v = r.vulnerability;
  return isObj(v) && isStr(v.id) && Array.isArray(v.packages) && v.packages.every((p) => isObj(p) && isStr(p.name)) &&
    [v.exploit, v.kev, v.epss, v.exposure].every(isInput) && [1, 2, 3].includes(v.priority as number) &&
    (r.sla == null || validateSla(r.sla) === null) && (r.ownership == null || validateOwnership(r.ownership) === null) &&
    (r.assigned == null || validateAssigned(r.assigned));
}

export function validateVulnPage(b: unknown): string | null {
  if (!isObj(b) || !Array.isArray(b.vulnerabilities) || typeof b.total !== "number" || !isObj(b.counts)) return "missing list of vulnerabilities";
  if (b.next !== null && typeof b.next !== "number") return "malformed next page";
  if (!b.vulnerabilities.every(rowOk)) return "malformed vulnerability";
  // Without this list a reader cannot tell "none" from "not read".
  const accounts = Array.isArray(b.accounts) &&
    b.accounts.every((a) => isObj(a) && isStr(a.id) && ["assessed", "partly", "not_assessed"].includes(a.state as string) && Array.isArray(a.reasons));
  return accounts ? null : "missing list of accounts";
}

export async function fetchVulnPage(path: string): Promise<VulnPage> {
  const b = await apiGet<unknown>(path, "vulnerabilities");
  const problem = validateVulnPage(b);
  if (problem) throw new ApiError(502, `The vulnerabilities could not be read: ${problem}.`);
  return b as VulnPage;
}

export const VULN_PATH = "/api/cloud/package-vulnerabilities";
export const VULN_FILTERS = ["priority", "severity", "cloud_account_id", "owner", "overdue", "status", "q", "image"] as const;
export type VulnFilter = (typeof VULN_FILTERS)[number];

/** The filters of the page address, as the API takes them. */
export function vulnFilters(params: { get(name: string): string | null }): URLSearchParams {
  const out = new URLSearchParams();
  for (const k of VULN_FILTERS) {
    const v = params.get(k)?.trim();
    if (v) out.set(k, v);
  }
  return out;
}

export const vulnPath = (filters: string, offset: number) => `${VULN_PATH}?${filters ? `${filters}&` : ""}limit=50&offset=${offset}`;
export const vulnExportPath = (filters: string) => `${VULN_PATH}/export${filters ? `?${filters}` : ""}`;

export const PRIORITY_LABEL = { 1: "1 · Exploited", 2: "2 · Urgent", 3: "3 · Planned" } as const;

const INPUT_NAME: Record<string, string> = { exploit: "known exploit", kev: "CISA list", epss: "EPSS score", exposure: "internet exposure" };

/** Why a vulnerability has its priority, in one sentence, and what was not known when it was ranked. */
export function priorityReason(v: VulnDetail, severity: string): string {
  const parts: string[] = [];
  if (v.kev.value === "yes") parts.push("on the CISA list of exploited vulnerabilities");
  if (v.exploit.value === "yes") parts.push("an exploit is known");
  if (v.exposure.value === "exposed") parts.push("the resource is open to the internet");
  if (v.epss.score !== undefined) parts.push(`EPSS ${epssText(v.epss)}`);
  parts.push(`${severity} severity`);
  const text = parts.join(", ");
  const unknown = v.unknown.map((k) => INPUT_NAME[k] ?? k);
  return `${text[0].toUpperCase()}${text.slice(1)}.${unknown.length ? ` Unknown: ${unknown.join(", ")}.` : ""}`;
}

export function epssText(i: VulnInput): string {
  if (i.score === undefined) return "Unknown";
  const pct = i.score * 100;
  return pct > 0 && pct < 0.1 ? "under 0.1%" : `${Number(pct.toFixed(1))}%`;
}

export type EmptyKind = "filtered" | "not_assessed" | "none" | "no_accounts";

/** What an empty list means. "None found" only when every account in question was read completely. */
export function emptyKind(accounts: VulnAccount[], filtered: boolean): EmptyKind {
  if (accounts.length === 0) return "no_accounts";
  if (accounts.some((a) => a.state !== "assessed")) return "not_assessed";
  return filtered ? "filtered" : "none";
}
