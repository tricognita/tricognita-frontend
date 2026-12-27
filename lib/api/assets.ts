import { apiGet } from "./client";

/**
 * The asset inventory (GET /api/cloud/resources). Account ids and ARNs arrive masked and are never rebuilt here. A
 * state the client does not know is an error: showing it as present would be a claim nobody made.
 */

export const ASSET_STATES = ["present", "not_confirmed", "not_found"] as const;
export type AssetState = (typeof ASSET_STATES)[number];

export const ASSET_STATE_LABEL: Record<AssetState, string> = {
  present: "Present",
  not_confirmed: "Not confirmed",
  not_found: "Not found",
};

export const ASSET_STATE_MEANING: Record<AssetState, string> = {
  present: "The last scan that looked for it found it.",
  not_confirmed: "The last scan could not confirm whether it still exists.",
  not_found: "A complete scan looked for it and it was not there.",
};

export interface Asset {
  id: string;
  accountId: string;
  accountRef: string;
  provider: string;
  region: string;
  type: string;
  name: string;
  state: AssetState;
  notFoundAt: string | null;
  lastSeenAt: string;
}

export interface AssetAccount {
  id: string;
  provider: string;
  ref: string;
  completeAt: string | null;
  hadGaps: boolean;
}

export interface AssetsPage {
  assets: Asset[];
  total: number;
  next: string | null;
  accounts: AssetAccount[];
}

export interface AssetFilters {
  state?: AssetState | null;
  account?: string;
  q?: string;
}

type Wire = Record<string, unknown>;

const text = (o: Wire, key: string): string => {
  const v = o[key];
  if (typeof v !== "string") throw new Error(`The asset list has no readable ${key}.`);
  return v;
};
const textOrNull = (o: Wire, key: string): string | null => (o[key] === null ? null : text(o, key));

export function parseAssetsPage(body: unknown): AssetsPage {
  const b = (body ?? {}) as Wire;
  if (!Array.isArray(b.resources) || !Array.isArray(b.accounts) || typeof b.total !== "number") {
    throw new Error("The asset list could not be read.");
  }
  return {
    assets: (b.resources as Wire[]).map((r) => {
      const state = text(r, "state") as AssetState;
      if (!ASSET_STATES.includes(state)) throw new Error("The asset list has a state this page does not know.");
      return {
        id: text(r, "id"),
        accountId: text(r, "connection_id"),
        accountRef: text(r, "cloud_account_id"),
        provider: text(r, "provider"),
        region: text(r, "region"),
        type: text(r, "resource_type"),
        name: text(r, "resource_name") || text(r, "resource_id"),
        state,
        notFoundAt: textOrNull(r, "not_found_at"),
        lastSeenAt: text(r, "last_seen_at"),
      };
    }),
    total: b.total,
    next: textOrNull(b, "next_cursor"),
    accounts: (b.accounts as Wire[]).map((a) => {
      const completeAt = textOrNull(a, "last_complete_scan_at");
      const gaps = a.last_complete_scan_had_gaps;
      if (completeAt && typeof gaps !== "boolean") throw new Error("The asset list does not say whether the last scan was complete.");
      return { id: text(a, "id"), provider: text(a, "provider"), ref: text(a, "ref"), completeAt, hadGaps: gaps === true };
    }),
  };
}

export function assetsPath(f: AssetFilters, cursor: string | null): string {
  const p = new URLSearchParams({ limit: "50" });
  if (f.state) p.set("state", f.state);
  if (f.account) p.set("account", f.account);
  if (f.q) p.set("q", f.q);
  if (cursor) p.set("cursor", cursor);
  return `/api/cloud/resources?${p}`;
}

export async function fetchAssets(path: string): Promise<AssetsPage> {
  return parseAssetsPage(await apiGet<unknown>(path, "The asset list"));
}

/** Why this account's list may be incomplete, or null when its last complete scan read everything. */
export function accountNote(a: AssetAccount): string | null {
  if (!a.completeAt) return "This account has not been completely scanned yet, so assets may be missing from this list.";
  if (a.hadGaps) return "The last complete scan could not read everything, so assets may be missing from this list.";
  return null;
}

export function emptyText(accounts: AssetAccount[], filtered: boolean): { title: string; description: string } {
  if (filtered) return { title: "No assets match these filters", description: "Clear the filters to see every recorded asset." };
  if (accounts.length === 0) return { title: "No connected accounts", description: "Connect a cloud account and scan it to see its assets here." };
  if (accounts.some((a) => accountNote(a) !== null)) {
    return { title: "No assets recorded yet", description: "This does not mean your accounts are empty: at least one has not been fully read by a scan." };
  }
  return { title: "No assets", description: "The last complete scan of every connected account found none." };
}
