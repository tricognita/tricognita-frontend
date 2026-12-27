/**
 * Threat detection enrichment context from GET /api/threats/detections/{id}
 * (API/threat_context.go). Shows open findings on linked resources, whether the
 * internet can reach each resource, and risk of the acting identity. Unknown or
 * missing data is shown explicitly with its reason, never as safe. All cloud
 * strings are rendered as plain text.
 */

export const THREAT_CONTEXT_STATES = ["known", "nothing_found", "not_known"] as const;
export type ThreatContextState = (typeof THREAT_CONTEXT_STATES)[number];

export interface ThreatAssetFinding {
  id: string;
  title: string;
  severity: string;
}

export interface ThreatAssetFindings {
  state: ThreatContextState;
  reason?: string;
  total: number;
  truncated?: boolean;
  items: ThreatAssetFinding[];
}

export interface ThreatAssetExposure {
  state: ThreatContextState;
  reason?: string;
  reachable?: boolean;
  edge_state?: string;
  path_hops?: number;
  entry_kind?: string;
  path_node_kinds?: string[];
}

export interface ThreatAssetContext {
  asset: string;
  resource_id?: string;
  resource_type?: string;
  findings: ThreatAssetFindings;
  exposure: ThreatAssetExposure;
}

export interface ThreatIdentityReason {
  code: string;
  text: string;
  points: number;
}

export interface ThreatIdentityRisk {
  id: string;
  name: string;
  kind: string;
  connection_id: string;
  admin: "yes" | "no" | "unknown";
  score: number;
  reasons: ThreatIdentityReason[];
  complete: boolean;
  unread: string[];
}

export interface ThreatPrincipalRisk {
  principal: string;
  state: ThreatContextState;
  reason?: string;
  identity?: ThreatIdentityRisk | null;
}

export interface ThreatContext {
  assets: ThreatAssetContext[];
  assets_truncated?: boolean;
  principal: ThreatPrincipalRisk;
}

type Wire = Record<string, unknown>;
const isObj = (v: unknown): v is Wire => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isOptStr = (v: unknown): boolean => v === undefined || isStr(v);
const isOptBool = (v: unknown): boolean => v === undefined || typeof v === "boolean";
const isNonNegInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const isOptNonNegInt = (v: unknown): boolean => v === undefined || isNonNegInt(v);
const isStrArray = (v: unknown): v is string[] => Array.isArray(v) && v.every(isStr);
const isState = (v: unknown): v is ThreatContextState => (THREAT_CONTEXT_STATES as readonly unknown[]).includes(v);

function validateIdentity(i: unknown): string | null {
  if (!isObj(i)) return "malformed context identity";
  if (![i.id, i.name, i.kind, i.connection_id].every(isStr)) return "malformed context identity";
  if (i.admin !== "yes" && i.admin !== "no" && i.admin !== "unknown") return "malformed context identity admin";
  if (typeof i.score !== "number" || !Number.isInteger(i.score)) return "malformed context identity score";
  if (typeof i.complete !== "boolean" || !isStrArray(i.unread)) return "malformed context identity completeness";
  if (!Array.isArray(i.reasons)) return "malformed context identity reasons";
  for (const r of i.reasons) {
    if (!isObj(r) || !isStr(r.code) || !isStr(r.text) || typeof r.points !== "number" || !Number.isInteger(r.points)) {
      return "malformed context identity reason";
    }
  }
  return null;
}

/** Validates the `context` object of GET /api/threats/detections/{id}. Returns an error string or null. */
export function validateThreatContext(c: unknown): string | null {
  if (!isObj(c)) return "malformed context";
  if (!Array.isArray(c.assets)) return "missing context assets";
  if (!isOptBool(c.assets_truncated)) return "malformed context assets_truncated";
  for (const a of c.assets) {
    if (!isObj(a)) return "malformed context asset";
    if (!isStr(a.asset) || !isOptStr(a.resource_id) || !isOptStr(a.resource_type)) return "malformed context asset";
    if (!isObj(a.findings) || !isState(a.findings.state) || !isOptStr(a.findings.reason) || !isNonNegInt(a.findings.total) || !isOptBool(a.findings.truncated) || !Array.isArray(a.findings.items)) {
      return "malformed context findings";
    }
    for (const f of a.findings.items) {
      if (!isObj(f) || ![f.id, f.title, f.severity].every(isStr) || f.id === "") return "malformed context finding";
    }
    if (!isObj(a.exposure) || !isState(a.exposure.state) || !isOptStr(a.exposure.reason) || !isOptBool(a.exposure.reachable) || !isOptStr(a.exposure.edge_state) || !isOptNonNegInt(a.exposure.path_hops) || !isOptStr(a.exposure.entry_kind)) {
      return "malformed context exposure";
    }
    if (a.exposure.path_node_kinds !== undefined && !isStrArray(a.exposure.path_node_kinds)) {
      return "malformed context exposure path";
    }
  }
  if (!isObj(c.principal) || !isStr(c.principal.principal) || !isState(c.principal.state) || !isOptStr(c.principal.reason)) {
    return "malformed context principal";
  }
  if (c.principal.identity !== undefined && c.principal.identity !== null) {
    const err = validateIdentity(c.principal.identity);
    if (err) return err;
  }
  return null;
}

const REASON_TEXT: Record<string, string> = {
  asset_not_in_inventory: "This resource is not in the current inventory.",
  no_graph_for_connection: "No security graph has been built for this connection yet.",
  graph_older_than_last_scan: "The security graph is older than the latest completed scan, so exposure and identity risk may be out of date.",
  connection_changed: "The connection changed after the last security graph was built. Scan again to refresh it.",
  graph_schema_outdated: "The security graph came from an older version. Scan again to refresh it.",
  graph_truncated: "The security graph was cut short because of its size, so a path may be missing.",
  network_not_fully_read: "Part of the network could not be read, so a route from the internet may be missing.",
  node_not_in_graph: "This resource was not found in the latest security graph.",
  principal_not_set: "No identity was recorded for this detection.",
  principal_not_in_graph: "This identity was not found in the latest security graph.",
};

/** Plain-English explanation for a context reason code. Unknown codes stay visible as plain text. */
export function threatContextReasonText(reason?: string): string {
  const raw = (reason ?? "").trim();
  if (!raw) return "No reason was recorded.";
  return REASON_TEXT[raw] ?? raw;
}

export const THREAT_CONTEXT_STATE_BADGE: Record<ThreatContextState, { label: string; intent: "info" | "neutral" | "warning" }> = {
  known: { label: "Known", intent: "info" },
  nothing_found: { label: "Nothing found", intent: "neutral" },
  not_known: { label: "Not known", intent: "warning" },
};
