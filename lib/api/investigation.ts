import { ApiError, apiPost } from "./client";

/**
 * Deterministic read-only graph & threat-event investigation (POST /api/investigation).
 * Traverses caller-supplied nodes, edges, and threat events with bounded depth/cardinality.
 */
export interface InvestigationNode {
  id: string;
  kind: string;
  label?: string;
  account_id?: string;
}

export interface InvestigationEdge {
  from: string;
  to: string;
  relation: string;
}

export interface InvestigationThreatEvent {
  id: string;
  resource_id?: string;
  actor_id?: string;
  event_type: string;
  severity: string;
  timestamp: string;
  summary: string;
}

export interface InvestigationRequest {
  root_id: string;
  nodes: InvestigationNode[];
  edges: InvestigationEdge[];
  events?: InvestigationThreatEvent[];
  max_depth?: number;
  max_visited_nodes?: number;
  max_timeline_events?: number;
}

export interface InvestigationSummary {
  rootId: string;
  maxDepth: number;
  truncated: boolean;
  reachableAssets: InvestigationNode[];
  connectedIdentities: InvestigationNode[];
  timeline: InvestigationThreatEvent[];
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

function parseNodes(raw: unknown): InvestigationNode[] | null {
  if (!Array.isArray(raw)) return null;
  const out: InvestigationNode[] = [];
  for (const n of raw) {
    if (!isObj(n) || !isStr(n.id) || !isStr(n.kind)) return null;
    if (n.label !== undefined && !isStr(n.label)) return null;
    if (n.account_id !== undefined && !isStr(n.account_id)) return null;
    out.push({
      id: n.id,
      kind: n.kind,
      ...(n.label !== undefined ? { label: n.label } : {}),
      ...(n.account_id !== undefined ? { account_id: n.account_id } : {}),
    });
  }
  return out;
}

function parseEvents(raw: unknown): InvestigationThreatEvent[] | null {
  if (!Array.isArray(raw)) return null;
  const out: InvestigationThreatEvent[] = [];
  for (const e of raw) {
    if (
      !isObj(e) ||
      !isStr(e.id) ||
      !isStr(e.event_type) ||
      !isStr(e.severity) ||
      !isStr(e.timestamp) ||
      !isStr(e.summary)
    ) {
      return null;
    }
    if (e.resource_id !== undefined && !isStr(e.resource_id)) return null;
    if (e.actor_id !== undefined && !isStr(e.actor_id)) return null;
    out.push({
      id: e.id,
      ...(e.resource_id !== undefined ? { resource_id: e.resource_id } : {}),
      ...(e.actor_id !== undefined ? { actor_id: e.actor_id } : {}),
      event_type: e.event_type,
      severity: e.severity,
      timestamp: e.timestamp,
      summary: e.summary,
    });
  }
  return out;
}

/** null when the answer is not the agreed shape. */
export function toInvestigationSummary(body: unknown): InvestigationSummary | null {
  if (!isObj(body)) return null;
  const {
    root_id: rootId,
    max_depth: maxDepth,
    truncated,
    reachable_assets: rawAssets,
    connected_identities: rawIdentities,
    timeline: rawTimeline,
  } = body;
  if (!isStr(rootId) || !isCount(maxDepth) || typeof truncated !== "boolean") return null;
  const reachableAssets = parseNodes(rawAssets);
  const connectedIdentities = parseNodes(rawIdentities);
  const timeline = parseEvents(rawTimeline);
  if (!reachableAssets || !connectedIdentities || !timeline) return null;
  return { rootId, maxDepth, truncated, reachableAssets, connectedIdentities, timeline };
}

export async function runInvestigation(req: InvestigationRequest): Promise<InvestigationSummary> {
  const body = await apiPost<unknown>("/api/investigation", "run investigation", req);
  const parsed = toInvestigationSummary(body);
  if (!parsed) {
    throw new ApiError(502, "investigation summary could not be loaded: the answer could not be read");
  }
  return parsed;
}
