import { ApiError, apiGet, apiSend } from "./client";

/**
 * The findings views of the Go API under /api/cloud: data stores, Kubernetes and threats. Account ids arrive masked. Every
 * answer says how many connected accounts were checked for it; an empty list without that is not good news.
 */

const SEVERITIES = ["critical", "high", "medium", "low", "informational"];

export interface ViewCoverage {
  accountsAssessed: number;
  accountsTotal: number;
  /** The oldest of the scans behind the answer. */
  asOf: string | null;
  /** Left out because of an approved exception. */
  excepted: number;
  /** The list was cut short. */
  truncated: boolean;
}

type Wire = Record<string, unknown>;
const unreadable = (what: string) => new Error(`The answer has no readable ${what}.`);
const obj = (v: unknown): Wire => {
  if (v === null || typeof v !== "object" || Array.isArray(v)) throw unreadable("content");
  return v as Wire;
};
const text = (o: Wire, key: string): string => {
  const v = o[key];
  if (typeof v !== "string" || !v.trim()) throw unreadable(key);
  return v;
};
const optional = (o: Wire, key: string): string => (typeof o[key] === "string" ? (o[key] as string) : "");
const count = (o: Wire, key: string): number => {
  const v = o[key];
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) throw unreadable(key);
  return v;
};
const list = (o: Wire, key: string): Wire[] => {
  const v = o[key];
  if (!Array.isArray(v) || count(o, "count") !== v.length) throw unreadable(key);
  return v.map(obj);
};
const optionalStringArray = (o: Wire, key: string): string[] => {
  const v = o[key];
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || !v.every((item) => typeof item === "string")) throw unreadable(key);
  return v as string[];
};
/** A severity the page does not know is "unknown", never a low one. */
const severity = (o: Wire): string => {
  const s = optional(o, "severity").toLowerCase();
  return SEVERITIES.includes(s) ? s : "unknown";
};
/** PostgreSQL prints "2026-01-02 03:04:05+00", which not every browser reads. */
export const wireTime = (v: string): string | null => {
  const iso = v.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00");
  return iso && !Number.isNaN(Date.parse(iso)) ? iso : null;
};

function coverage(b: Wire): ViewCoverage {
  const c = {
    accountsAssessed: count(b, "accounts_assessed"),
    accountsTotal: count(b, "accounts_total"),
    asOf: b.as_of === null ? null : text(b, "as_of"),
    excepted: count(b, "excepted"),
    truncated: b.truncated === true,
  };
  if (c.accountsAssessed > c.accountsTotal) throw unreadable("accounts_assessed");
  return c;
}

/** What an empty list means. It is an all-clear only when every connected account was checked. */
export function emptyText(c: ViewCoverage, what: string, checked: string): { title: string; description: string } {
  if (c.accountsTotal === 0) return { title: "No connected AWS accounts", description: `Connect an AWS account and scan it to see its ${what} here.` };
  if (c.accountsAssessed === 0) return { title: "Not assessed yet", description: `No completed scan has fully checked ${checked} in your AWS accounts, so this is not an all-clear.` };
  if (c.accountsAssessed < c.accountsTotal) return { title: `No ${what} so far`, description: "This does not mean there are none: some accounts were not fully checked." };
  if (c.excepted > 0) return { title: `No open ${what}`, description: "The failing checks all have an approved exception." };
  return { title: `No ${what}`, description: "Every connected account was checked and nothing failed." };
}

// ── Data stores ─────────────────────────────────────────────────────────────

export interface DataStore {
  key: string;
  name: string;
  type: string;
  region: string;
  accountRef: string;
  /** null when the store was not classified, or nothing in it was recognised. */
  sensitivity: string | null;
  kind: string | null;
  exposure: string;
}

export const EXPOSURE_LABEL: Record<string, string> = {
  public_exposure: "Open to the public",
  encryption_gap: "Encryption is missing or weak",
  configuration_gap: "Another failed check",
  no_open_finding: "No open finding",
};
export const DATA_KIND_LABEL: Record<string, string> = {
  PII: "Personal data", PHI: "Health data", FINANCIAL: "Payment or financial data", INTERNAL: "Credentials or internal data", PUBLIC: "Public data",
};

export interface DataStores extends ViewCoverage { stores: DataStore[]; critical: number }

export function parseDataStores(body: unknown): DataStores {
  const b = obj(body);
  return {
    ...coverage(b),
    critical: count(b, "restricted_count"),
    stores: list(b, "assets").map((a, i) => {
      const s = text(a, "sensitivity");
      const kind = text(a, "classification");
      const ref = text(a, "resource_ref");
      const classified = s !== "UNCLASSIFIED" && kind !== "NOT_CLASSIFIED";
      return {
        key: `${ref}#${i}`, name: ref.replace(/^arn:aws:s3:::/, ""), type: optional(a, "resource_type"), region: optional(a, "region"), accountRef: optional(a, "account_ref"),
        sensitivity: classified ? s.toLowerCase() : null, kind: classified ? kind : null, exposure: text(a, "exposure"),
      };
    }),
  };
}
export const DATA_STORES_PATH = "/api/cloud/dspm";
export const fetchDataStores = async (path: string) => parseDataStores(await apiGet<unknown>(path, "Data security"));

// ── Kubernetes ──────────────────────────────────────────────────────────────

/** Structured RBAC attribution matching API/k8s/rbac.go RBACDetail. */
export interface RbacDetail {
  role: string;
  roleSource: string; // submitted | builtin | aggregated | role_not_submitted
  bound: boolean;
  scope: string; // cluster | namespace:<ns> | namespaces | unbound
  rules: string[];
  bindings: string[];
  subjects: string[];
  fullRiskSeverity: string; // lowercase severity when set, "unknown" if unrecognised, or ""
  aggregationSelectors: string[];
}

export const RBAC_ROLE_SOURCE_LABEL: Record<string, string> = {
  submitted: "included in this file",
  builtin: "built-in Kubernetes role",
  aggregated: "aggregated role (permissions not fully known)",
  role_not_submitted: "role not included in this file (rights unknown)",
};

export function rbacRoleSourceText(source: string): string {
  return RBAC_ROLE_SOURCE_LABEL[source] ?? "unknown source";
}

export function rbacScopeText(scope: string): string {
  if (scope === "cluster") return "Cluster-wide";
  if (scope === "namespaces") return "Multiple namespaces";
  if (scope === "unbound") return "Unbound (in this file)";
  if (scope.startsWith("namespace:")) return `Namespace: ${scope.slice("namespace:".length)}`;
  return scope.trim() ? scope : "Unknown";
}

export function parseRbacDetail(raw: unknown): RbacDetail | null {
  if (raw === undefined || raw === null) return null;
  const r = obj(raw);
  if (typeof r.role !== "string" || typeof r.bound !== "boolean") throw unreadable("rbac");
  const rawFullRisk = optional(r, "full_risk_severity").toLowerCase();
  const fullRiskSeverity = rawFullRisk ? (SEVERITIES.includes(rawFullRisk) ? rawFullRisk : "unknown") : "";
  return {
    role: r.role,
    roleSource: optional(r, "role_source"),
    bound: r.bound,
    scope: optional(r, "scope"),
    rules: optionalStringArray(r, "rules"),
    bindings: optionalStringArray(r, "bindings"),
    subjects: optionalStringArray(r, "subjects"),
    fullRiskSeverity,
    aggregationSelectors: optionalStringArray(r, "aggregation_selectors"),
  };
}

export interface KubernetesFinding {
  key: string;
  /** "eks" from a cloud scan, "file" from a workload file that was checked here. */
  source: "eks" | "file";
  title: string;
  severity: string;
  resource: string;
  namespace: string;
  accountRef: string;
  fix: string;
  rbac: RbacDetail | null;
}
export interface Kubernetes extends ViewCoverage { clusters: number; findings: KubernetesFinding[] }

/** An engine's remediation is JSON ({"text": …}) or plain text. */
const fixText = (v: string): string => {
  try {
    const t = (JSON.parse(v) as { text?: unknown } | null)?.text;
    return typeof t === "string" ? t : "";
  } catch {
    return v;
  }
};

export function parseKubernetes(body: unknown): Kubernetes {
  const b = obj(body);
  return {
    ...coverage(b),
    clusters: count(b, "eks_clusters"),
    findings: list(b, "findings").map((f, i) => {
      const source = text(f, "source");
      if (source !== "eks_scan" && source !== "k8s_manifest") throw unreadable("source");
      return {
        key: `${text(f, "rule_id")}#${i}`,
        source: source === "eks_scan" ? "eks" : "file",
        title: text(f, "title"),
        severity: severity(f),
        resource: text(f, "resource_ref"),
        namespace: optional(f, "namespace"),
        accountRef: optional(f, "account_ref"),
        fix: fixText(optional(f, "remediation")),
        rbac: parseRbacDetail(f.rbac),
      };
    }),
  };
}
export const KUBERNETES_PATH = "/api/cloud/kspm";
export const fetchKubernetes = async (path: string) => parseKubernetes(await apiGet<unknown>(path, "Kubernetes security"));

/** The API accepts requests up to 1 MiB through maxBodyMiddleware. */
export const MANIFEST_MAX_BYTES = 1024 * 1024;

export interface AuditFinding {
  key: string;
  ruleId: string;
  title: string;
  severity: string;
  resource: string;
  resourceKind: string;
  namespace: string;
  detail: string;
  fix: string;
  rbac: RbacDetail | null;
}

export interface FileCheck {
  /** Objects (workloads or RBAC objects) that were checked. */
  checked: number;
  problems: number;
  notChecked: Array<{ kind: string; name: string; reason: string; code: string }>;
  /** Findings returned directly by POST /api/k8s/audit, including RBAC details when present. */
  findings: AuditFinding[];
}

export const NOT_CHECKED_REASON: Record<string, string> = {
  unsupported_kind: "this kind of object is not checked",
  unreadable: "it could not be read",
  no_name: "it has no name",
  no_containers: "it has no containers",
  role_not_submitted: "the Role or ClusterRole it references was not included in this file, so its rights are not known",
  aggregated_role_not_fully_known: "it is an aggregated ClusterRole whose combined permissions are not fully known from this file",
};

const INCOMPLETE_RBAC_REASONS = new Set(["role_not_submitted", "aggregated_role_not_fully_known"]);

function parseAuditFindings(raw: unknown): AuditFinding[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw unreadable("findings");
  return raw.map((item, i) => {
    const f = obj(item);
    const ruleId = optional(f, "rule_id");
    const resource = optional(f, "resource_name");
    const namespace = optional(f, "namespace");
    return {
      key: `${ruleId || "finding"}#${resource}#${namespace}#${i}`,
      ruleId,
      title: optional(f, "title") || "Kubernetes finding",
      severity: severity(f),
      resource,
      resourceKind: optional(f, "resource_kind"),
      namespace,
      detail: optional(f, "detail"),
      fix: fixText(optional(f, "remediation")),
      rbac: parseRbacDetail(f.rbac),
    };
  });
}

export function parseFileCheck(body: unknown): FileCheck {
  const b = obj(body);
  const checked = count(b, "checked");
  if (!Array.isArray(b.not_checked)) throw unreadable("result");
  const rawNotChecked = b.not_checked.map(obj);
  const hasIncompleteRbac = rawNotChecked.some((n) => INCOMPLETE_RBAC_REASONS.has(optional(n, "reason")));
  if (checked === 0 && !hasIncompleteRbac) throw unreadable("result");
  return {
    checked,
    problems: count(obj(b.summary), "total"),
    notChecked: rawNotChecked.map((n) => {
      const code = optional(n, "reason");
      return {
        kind: optional(n, "kind"),
        name: optional(n, "name"),
        code,
        reason: NOT_CHECKED_REASON[code] ?? "no reason was given",
      };
    }),
    findings: parseAuditFindings(b.findings),
  };
}

/** Checks a file of `kubectl get … -o json` output. The API stores the result; the file itself is not kept. */
export async function checkWorkloadFile(content: string): Promise<FileCheck> {
  let json: unknown;
  try {
    json = JSON.parse(content);
  } catch {
    throw new Error("This file is not JSON. Export it with kubectl and “-o json”, then choose it again.");
  }
  try {
    return parseFileCheck(await apiSend<unknown>("POST", "/api/k8s/audit", "check this file", json));
  } catch (e) {
    if (e instanceof ApiError && e.code === "manifest_too_large") {
      throw new Error("This file is too large or has too many objects (at most 5,000 objects). Export fewer namespaces or split the resource kinds into separate files and try again.");
    }
    if (e instanceof ApiError && e.code === "no_workload_to_check") {
      throw new Error("Nothing in this file can be checked: it has no pod, deployment, stateful set, daemon set, replica set, job, cron job, Role, ClusterRole, RoleBinding or ClusterRoleBinding.");
    }
    if (e instanceof ApiError && e.code === "results_not_stored") {
      throw new Error("The result could not be saved, so nothing was changed. Try again shortly.");
    }
    if (e instanceof ApiError && (e.status === 400 || e.status === 413)) {
      throw new Error("This file could not be read. It must be “kubectl … -o json” output and smaller than 1 MB.");
    }
    throw e;
  }
}

// ── Threats ─────────────────────────────────────────────────────────────────

export interface Threat {
  key: string;
  title: string;
  severity: string;
  tactic: string;
  resource: string;
  accountRef: string;
  observedAt: string | null;
  /** What to do, for an event that was sent to Tricognita. */
  advice: string;
}
export interface Threats extends ViewCoverage {
  threats: Threat[];
  /** A detector or log that is off or incomplete: nothing was detected, but something could be missed. */
  safeguards: Threat[];
}

export const TACTIC_LABEL: Record<string, string> = {
  defense_evasion: "Hiding activity", exfiltration: "Data leaving", privilege_escalation: "Gaining more access",
  initial_access: "Getting in", suspicious_activity: "Suspicious activity",
};

export function parseThreats(body: unknown): Threats {
  const b = obj(body);
  const all = list(b, "threats").map((t, i): Threat => {
    const event = text(t, "source") === "cdr_event";
    return {
      key: `${i}`, title: event ? text(t, "rule_id") : text(t, "title"), advice: event ? optional(t, "title") : "", severity: severity(t), tactic: text(t, "tactic"),
      resource: optional(t, "resource_ref"), accountRef: optional(t, "account_ref"), observedAt: wireTime(optional(t, "observed_at")),
    };
  });
  return { ...coverage(b), threats: all.filter((t) => t.tactic !== "missing_safeguard"), safeguards: all.filter((t) => t.tactic === "missing_safeguard") };
}
export const THREATS_PATH = "/api/cloud/threats";
export const fetchThreats = async (path: string) => parseThreats(await apiGet<unknown>(path, "Threats"));
