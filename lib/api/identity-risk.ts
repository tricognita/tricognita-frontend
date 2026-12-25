import { apiGet } from "./client";

/**
 * Identity risks in connected AWS accounts (GET /api/cloud/ciem): the open identity findings, as the
 * Findings page has them. Account ids arrive masked. The answer also says how many checks gave a result, and the page must show
 * that next to every count: "none found" by checks that did not run is not good news.
 */

export const RISK_CATEGORIES = ["privilege_escalation", "mfa_gap", "stale_credentials", "trust_exposure", "other"] as const;
export type RiskCategory = (typeof RISK_CATEGORIES)[number];

export const RISK_LABEL: Record<RiskCategory, string> = {
  privilege_escalation: "Privilege escalation",
  mfa_gap: "Missing MFA",
  stale_credentials: "Old or unused credentials",
  trust_exposure: "Risky trust",
  other: "Other identity checks",
};

export const RISK_MEANING: Record<RiskCategory, string> = {
  privilege_escalation: "A policy lets an identity give itself more access.",
  mfa_gap: "An identity can sign in without multi-factor authentication.",
  stale_credentials: "Access keys, passwords or permissions that are old or not used.",
  trust_exposure: "A role can be assumed more widely than it should be.",
  other: "Every other failing identity check.",
};

const SEVERITIES = ["critical", "high", "medium", "low", "informational"];

export interface IdentityRisk {
  id: string;
  checkId: string;
  title: string;
  severity: string;
  /** The last part of the identifier: a user, role or policy name. */
  resource: string;
  connectionId: string;
  accountRef: string;
  category: RiskCategory;
}

export interface CategorySummary {
  category: RiskCategory;
  found: number;
  /** null for "other", which has no fixed list of checks. */
  checks: { total: number; withResult: number } | null;
}

export interface IdentityRisks {
  risks: IdentityRisk[];
  categories: CategorySummary[];
  total: number;
  /** Left out because of an approved exception. */
  excepted: number;
  accountsTotal: number;
  accountsAssessed: number;
  asOf: string | null;
}

type Wire = Record<string, unknown>;

const unreadable = (what: string) => new Error(`The identity risks have no readable ${what}.`);
const text = (o: Wire, key: string): string => {
  const v = o[key];
  if (typeof v !== "string" || !v.trim()) throw unreadable(key);
  return v;
};
const count = (o: Wire | undefined, key: string): number => {
  const v = o?.[key];
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw unreadable(key);
  return v;
};

export function parseIdentityRisks(body: unknown): IdentityRisks {
  const b = (body ?? {}) as Wire;
  if (!Array.isArray(b.findings)) throw unreadable("findings");
  const found = b.categories as Wire | undefined;
  const checks = b.category_checks as Record<string, Wire> | undefined;
  const risks = (b.findings as Wire[]).map((f) => {
    const category = text(f, "category") as RiskCategory;
    const severity = text(f, "severity").toLowerCase();
    if (!RISK_CATEGORIES.includes(category)) throw unreadable("category");
    if (!SEVERITIES.includes(severity)) throw unreadable("severity");
    return {
      id: text(f, "finding_id"),
      checkId: text(f, "check_id"),
      title: text(f, "title"),
      severity,
      resource: text(f, "resource_ref").split(/[:/]/).filter(Boolean).pop() ?? "",
      connectionId: text(f, "connection_id"),
      accountRef: text(f, "account_ref"),
      category,
    };
  });
  // An answer that contradicts itself must not end as an empty page.
  const total = count(b, "count");
  const perCategory = RISK_CATEGORIES.map((c) => ({ found: count(found, c), listed: risks.filter((r) => r.category === c).length }));
  if (total < risks.length || perCategory.reduce((n, c) => n + c.found, 0) !== total || perCategory.some((c) => c.listed > c.found)) throw unreadable("count");
  if (count(b, "accounts_total") === 0 && total + count(b, "excepted") > 0) throw unreadable("count");
  const asOf = b.as_of === null ? null : text(b, "as_of");
  return {
    risks,
    categories: RISK_CATEGORIES.map((category) => ({
      category,
      found: count(found, category),
      checks: category === "other" ? null : { total: count(checks?.[category], "total"), withResult: count(checks?.[category], "with_result") },
    })),
    total,
    excepted: count(b, "excepted"),
    accountsTotal: count(b, "accounts_total"),
    accountsAssessed: count(b, "accounts_assessed"),
    asOf,
  };
}

export const IDENTITY_RISKS_PATH = "/api/cloud/ciem?provider=aws";

export async function fetchIdentityRisks(path: string): Promise<IdentityRisks> {
  return parseIdentityRisks(await apiGet<unknown>(path, "The identity risks"));
}

/** What a category's count is based on. */
export function categoryNote(c: CategorySummary, accountsTotal: number): string | null {
  if (!c.checks) return null;
  const { total, withResult } = c.checks;
  const where = accountsTotal > 1 ? " in every account" : "";
  if (withResult === 0) return c.found > 0 ? `None of the ${total} checks gave a full result${where}, so there may be more.` : `Not assessed: none of the ${total} checks gave a full result${where}.`;
  if (withResult < total) return `${withResult} of ${total} checks gave a full result${where}, so there may be more.`;
  return `All ${total} checks gave a result${where}.`;
}

/** A zero is only shown as a number when at least one check stands behind it. */
export function categoryCount(c: CategorySummary): string {
  return c.found === 0 && c.checks?.withResult === 0 ? "Not assessed" : String(c.found);
}

export function emptyRisksText(r: IdentityRisks): { title: string; description: string } {
  if (r.accountsTotal === 0) return { title: "No connected AWS accounts", description: "Connect an AWS account and scan it to see its identity risks here." };
  if (r.accountsAssessed === 0) return { title: "Identities have not been assessed yet", description: "No completed scan has checked the identities in your AWS accounts." };
  if (r.accountsAssessed < r.accountsTotal || r.categories.some((c) => c.checks && (c.checks.total === 0 || c.checks.withResult < c.checks.total))) {
    return { title: "No identity risks found so far", description: "This does not mean there are none: some checks did not give a full result." };
  }
  if (r.excepted > 0) return { title: "No open identity risks", description: "The failing checks all have an approved exception." };
  return { title: "No identity risks found", description: "Every check listed above gave a result and none failed." };
}
