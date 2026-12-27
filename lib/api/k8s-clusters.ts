import { ApiError, apiGet } from "./client";
import { NOT_CHECKED_REASON } from "./cloud-views";

/**
 * Running Kubernetes clusters (GET /api/k8s/clusters). Mirrors API/k8s_clusters.go.
 * The API decides the status, including out of date; a cluster without a recorded run is never shown as checked.
 */

export const K8S_CLUSTERS_PATH = "/api/k8s/clusters";
export const K8S_CLUSTERS_STALE_HOURS = 48;

export const CLUSTER_SEVERITIES = ["critical", "high", "medium", "low"] as const;
export type ClusterSeverity = (typeof CLUSTER_SEVERITIES)[number];

export interface K8sClusterNotCheckedItem {
  kind?: string;
  name?: string;
  reason: string;
}

export interface K8sClusterSeverityCounts {
  critical: number;
  high: number;
  medium: number;
  low: number;
  /** Any severity key the UI does not recognise is counted here so it is never hidden. */
  unknown: number;
}

export interface K8sClusterRun {
  id: string;
  checked_at: string;
  complete: boolean;
  objects_checked: number;
  not_checked: number;
  not_checked_items: K8sClusterNotCheckedItem[];
  findings_count: number;
  stale_removed: number;
  result: string;
}

export interface K8sCluster {
  cluster: string;
  source: string;
  /** null when problems are stored for the cluster but no run was recorded. */
  last_run: K8sClusterRun | null;
  findings: Record<string, number>;
  out_of_date: boolean | null;
  /** "complete" | "partial" | "out_of_date" | "not_assessed"; anything else is shown as not known. */
  status: string;
}

export interface K8sClustersResponse {
  clusters: K8sCluster[];
  count: number;
  stale_after_hours: number;
  truncated?: boolean;
}

export interface K8sClusterStatusDisplay {
  label: string;
  intent: "success" | "warning" | "neutral";
}

const CLUSTER_NOT_CHECKED_EXTRA: Record<string, string> = {
  partial_export: "the export did not include every supported object kind",
  cluster_out_of_date: "no run has been reported in the last 48 hours",
  not_checked: "this object was not checked",
};

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isOptStr = (v: unknown): boolean => v === undefined || v === null || isStr(v);
const isNonNegInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

const validRun = (r: unknown): boolean =>
  isObj(r) &&
  isStr(r.id) &&
  isStr(r.checked_at) &&
  !Number.isNaN(Date.parse(r.checked_at)) &&
  typeof r.complete === "boolean" &&
  [r.objects_checked, r.not_checked, r.findings_count, r.stale_removed].every(isNonNegInt) &&
  isStr(r.result) &&
  Array.isArray(r.not_checked_items) &&
  r.not_checked_items.every((i) => isObj(i) && isOptStr(i.kind) && isOptStr(i.name) && isStr(i.reason));

/** Validates GET /api/k8s/clusters. Returns a short reason string when unusable. */
export function validateK8sClusters(body: unknown): string | null {
  if (!isObj(body)) return "not an object";
  if (!Array.isArray(body.clusters)) return "missing clusters";
  if (!isNonNegInt(body.count)) return "malformed count";
  if (!isNonNegInt(body.stale_after_hours) || body.stale_after_hours === 0) return "malformed stale_after_hours";
  if (body.truncated !== undefined && typeof body.truncated !== "boolean") return "malformed truncated flag";
  for (const row of body.clusters) {
    if (!isObj(row) || !isStr(row.cluster) || !row.cluster.trim() || !isStr(row.source)) return "malformed cluster entry";
    if (!isStr(row.status) || !row.status.trim()) return "missing status";
    if (row.last_run !== null && !validRun(row.last_run)) return "malformed last_run";
    if (row.out_of_date !== null && typeof row.out_of_date !== "boolean") return "malformed out_of_date";
    if (!isObj(row.findings) || !isNonNegInt(row.findings.total) || !Object.values(row.findings).every(isNonNegInt)) return "malformed findings";
  }
  return null;
}

export function parseK8sClusters(body: unknown): K8sClustersResponse {
  const problem = validateK8sClusters(body);
  if (problem) throw new ApiError(502, `Kubernetes clusters: incomplete answer (${problem})`);
  return body as K8sClustersResponse;
}

export async function fetchK8sClusters(path = K8S_CLUSTERS_PATH): Promise<K8sClustersResponse> {
  return parseK8sClusters(await apiGet<unknown>(path, "Kubernetes clusters"));
}

/** Plain-English status. Only a recorded, complete and recent run is green. */
export function clusterStatusDisplay(c: Pick<K8sCluster, "status" | "last_run" | "out_of_date">): K8sClusterStatusDisplay {
  if (!c.last_run || c.status === "not_assessed") return { label: "Not checked", intent: "neutral" };
  if (c.status === "out_of_date" || c.out_of_date) return { label: "Out of date", intent: "warning" };
  if (c.status === "partial" || !c.last_run.complete) return { label: "Partly checked", intent: "warning" };
  if (c.status === "complete") return { label: "Checked", intent: "success" };
  return { label: "Not known", intent: "neutral" };
}

/** Normalises severity keys case-insensitively without dropping unrecognised severities. */
export function normalizeSeverityCounts(raw: Record<string, number>): K8sClusterSeverityCounts {
  const out: K8sClusterSeverityCounts = { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 };
  for (const [key, value] of Object.entries(raw)) {
    const k = key.trim().toLowerCase();
    if (k === "total") continue;
    if (k === "critical" || k === "high" || k === "medium" || k === "low") {
      out[k] += value;
    } else {
      out.unknown += value;
    }
  }
  return out;
}

export function clusterProblemTotal(counts: K8sClusterSeverityCounts): number {
  return counts.critical + counts.high + counts.medium + counts.low + counts.unknown;
}

/** Translates a not-checked reason code into plain words, preserving unknown codes honestly. */
export function clusterNotCheckedReasonText(reason: string): string {
  const code = reason.trim();
  if (!code) return "no reason was given";
  const lower = code.toLowerCase();
  return NOT_CHECKED_REASON[lower] ?? CLUSTER_NOT_CHECKED_EXTRA[lower] ?? code;
}

/** Formats one not-checked item into a plain-English phrase. */
export function clusterNotCheckedText(item: K8sClusterNotCheckedItem): string {
  const subject = [item.kind, item.name].filter(Boolean).join(" ") || "An object";
  return `${subject}: ${clusterNotCheckedReasonText(item.reason)}`;
}
