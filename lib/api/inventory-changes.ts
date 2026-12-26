import { apiGet } from "./client";
import { ASSET_STATES, type AssetState } from "./assets";

/**
 * Inventory history (GET /api/cloud/inventory/...): the recorded scans of one account, the difference between two of
 * them, and the assets as one scan left them. "Unsure" is kept apart from added and removed everywhere: it means a scan
 * did not look, or could not. Names and ids arrive masked.
 */

export const CHANGE_KINDS = ["added", "removed", "changed", "unsure"] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

export const CHANGE_LABEL: Record<ChangeKind, string> = {
  added: "New",
  removed: "No longer found",
  changed: "Changed",
  unsure: "Cannot tell",
};

export const CHANGE_MEANING: Record<ChangeKind, string> = {
  added: "The earlier scan looked there and did not find it. The later one did.",
  removed: "The later scan looked for it and it was not there.",
  changed: "Both scans found it, with a difference.",
  unsure: "One of the scans did not look there or could not read it, so it is not known whether anything changed.",
};

const UNSURE: Record<string, string> = {
  earlier_scan_did_not_look: "The earlier scan did not look here, so this may have existed already.",
  earlier_scan_did_not_confirm: "The earlier scan could not confirm it, so it is not known when it went.",
  later_scan_did_not_confirm: "The later scan could not confirm it, so it may still exist.",
};
export const unsureText = (reason: string | null): string => (reason && UNSURE[reason]) || CHANGE_MEANING.unsure;

export interface InventoryScan {
  id: string;
  at: string;
  fullScope: boolean;
  hadGaps: boolean;
  resources: number;
}

export interface ChangeDetail {
  field: string;
  check: string;
  before: string;
  after: string;
}

export interface InventoryChange {
  id: string;
  kind: ChangeKind;
  reason: string | null;
  name: string;
  type: string;
  region: string;
  details: ChangeDetail[];
  detailsTotal: number;
}

export interface ChangesPage {
  from: InventoryScan;
  to: InventoryScan;
  counts: Record<ChangeKind, number>;
  changes: InventoryChange[];
  next: string | null;
}

export interface InventoryAtPage {
  scan: InventoryScan;
  assets: Array<{ id: string; name: string; type: string; region: string; state: AssetState }>;
  next: string | null;
}

type Wire = Record<string, unknown>;
const obj = (v: unknown): Wire => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Wire) : {});
function need<T>(o: Wire, key: string, type: "string" | "number" | "boolean"): T {
  if (typeof o[key] !== type) throw new Error(`The inventory history has no readable ${key}.`);
  return o[key] as T;
}
const text = (o: Wire, key: string) => need<string>(o, key, "string");
const list = (o: Wire, key: string): Wire[] => {
  if (!Array.isArray(o[key])) throw new Error(`The inventory history has no readable ${key}.`);
  return (o[key] as unknown[]).map(obj);
};
const cursor = (o: Wire) => (o.next_cursor === null ? null : text(o, "next_cursor"));

const parseScan = (s: Wire): InventoryScan => ({
  id: text(s, "scan_id"),
  at: text(s, "observed_at"),
  fullScope: need(s, "full_scope", "boolean"),
  hadGaps: need(s, "had_gaps", "boolean"),
  resources: need(s, "resources", "number"),
});

export const parseScans = (body: unknown): InventoryScan[] => list(obj(body), "snapshots").map(parseScan);

export function parseChanges(body: unknown): ChangesPage {
  const b = obj(body);
  const counts = obj(b.counts);
  return {
    from: parseScan(obj(b.from)),
    to: parseScan(obj(b.to)),
    counts: Object.fromEntries(CHANGE_KINDS.map((k) => [k, need(counts, k, "number")])) as Record<ChangeKind, number>,
    changes: list(b, "changes").map((c) => {
      const kind = text(c, "kind") as ChangeKind;
      if (!CHANGE_KINDS.includes(kind)) throw new Error("The inventory history has a change this page does not know.");
      return {
        id: text(c, "id"),
        kind,
        reason: typeof c.reason === "string" ? c.reason : null,
        name: text(c, "resource_name") || text(c, "resource_id"),
        type: text(c, "resource_type"),
        region: text(c, "region"),
        details: list(c, "details").map((d) => ({
          field: text(d, "field"),
          check: String(d.title ?? d.check_id ?? ""),
          before: String(d.before ?? ""),
          after: String(d.after ?? ""),
        })),
        detailsTotal: need(c, "details_total", "number"),
      };
    }),
    next: cursor(b),
  };
}

export function parseInventoryAt(body: unknown): InventoryAtPage {
  const b = obj(body);
  return {
    scan: parseScan(obj(b.snapshot)),
    assets: list(b, "resources").map((r) => {
      const state = text(r, "state") as AssetState;
      if (!ASSET_STATES.includes(state)) throw new Error("The inventory history has a state this page does not know.");
      return { id: text(r, "id"), name: text(r, "resource_name") || text(r, "resource_id"), type: text(r, "resource_type"), region: text(r, "region"), state };
    }),
    next: cursor(b),
  };
}

const path = (view: string, q: Record<string, string>, next?: string | null) =>
  `/api/cloud/inventory/${view}?${new URLSearchParams({ ...q, ...(next ? { cursor: next } : {}) })}`;
export const scansPath = (account: string) => path("snapshots", { account });
export const changesPath = (account: string, from: string, to: string, kind: ChangeKind | null, next: string | null) =>
  path("changes", { account, from, to, limit: "50", ...(kind ? { kind } : {}) }, next);
export const inventoryAtPath = (account: string, scan: string, next: string | null) => path("at", { account, scan, limit: "50" }, next);

const WHAT = "The inventory history";
export const fetchScans = async (p: string) => parseScans(await apiGet<unknown>(p, WHAT));
export const fetchChanges = async (p: string) => parseChanges(await apiGet<unknown>(p, WHAT));
export const fetchInventoryAt = async (p: string) => parseInventoryAt(await apiGet<unknown>(p, WHAT));

const ANSWER: Record<string, string> = { PASS: "passed", FAIL: "failed" };

/** One difference as a sentence. */
export function detailText(d: ChangeDetail): string {
  if (d.field === "answer") return `${d.check}: ${ANSWER[d.before] ?? d.before} before, ${ANSWER[d.after] ?? d.after} now`;
  if (d.before || d.after) return `${d.field[0].toUpperCase()}${d.field.slice(1)}: ${d.before} before, ${d.after} now`;
  return `${d.field[0].toUpperCase()}${d.field.slice(1)} changed`;
}

/** What a recorded scan can and cannot show, or null when it read everything. */
export function scanNote(s: InventoryScan): string | null {
  if (!s.fullScope) return "it looked at only part of the account";
  if (s.hadGaps) return "it could not read everything";
  return null;
}

/** The two scans to compare: the chosen ones when they are valid and in order, else the last two. */
export function pickScans(scans: InventoryScan[], from: string, to: string): [InventoryScan, InventoryScan] | null {
  const later = scans.findIndex((s) => s.id === to);
  const t = later >= 0 && later < scans.length - 1 ? later : 0; // newest first
  const f = scans.findIndex((s) => s.id === from);
  const pair = [scans[f > t ? f : t + 1], scans[t]];
  return pair[0] && pair[1] ? [pair[0], pair[1]] : null;
}
