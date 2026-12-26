import { apiGet } from "./client";
import { ASSET_STATES, type AssetState } from "./assets";

/**
 * The AI asset inventory (GET /api/aws/ai-assets). An empty list means "none" only for a kind whose coverage is
 * ASSESSED; anything unread is carried with its reason and shown as not assessed. Ids arrive masked.
 */

export interface AiAccount {
  id: string;
  ref: string;
  notAssessed: string | null;
  regionListReason: string | null;
}

export interface AiAsset {
  id: string;
  kind: string;
  name: string;
  accountId: string;
  state: AssetState;
  lastSeenAt: string;
  links: string[];
  linksReason: string | null;
}

export interface AiCoverage {
  accountId: string;
  kind: string;
  assessed: boolean;
  reason: string | null;
  simulated: boolean;
}

export interface AiRegion {
  region: string;
  assets: AiAsset[];
  coverage: AiCoverage[];
}

export interface AiInventory {
  accounts: AiAccount[];
  regions: AiRegion[];
}

type Wire = Record<string, unknown>;

const text = (o: Wire, key: string): string => {
  const v = o[key];
  if (typeof v !== "string") throw new Error(`The AI asset list has no readable ${key}.`);
  return v;
};
const textOrNull = (o: Wire, key: string): string | null => (o[key] === null ? null : text(o, key));
const list = (o: Wire, key: string): Wire[] => {
  const v = o[key];
  if (!Array.isArray(v)) throw new Error(`The AI asset list has no readable ${key}.`);
  return v as Wire[];
};

export function parseAiInventory(body: unknown): AiInventory {
  const b = (body ?? {}) as Wire;
  return {
    accounts: list(b, "accounts").map((a) => ({
      id: text(a, "connection_id"),
      ref: text(a, "ref"),
      notAssessed: textOrNull(a, "not_assessed_reason"),
      regionListReason: textOrNull(a, "region_list_reason"),
    })),
    regions: list(b, "regions").map((r) => ({
      region: text(r, "region"),
      assets: list(r, "assets").map((a) => {
        const state = text(a, "state") as AssetState;
        if (!ASSET_STATES.includes(state)) throw new Error("The AI asset list has a state this page does not know.");
        return {
          id: text(a, "id"),
          kind: text(a, "kind"),
          name: text(a, "name"),
          accountId: text(a, "connection_id"),
          state,
          lastSeenAt: text(a, "last_seen_at"),
          links: list(a, "links").map(String),
          linksReason: textOrNull(a, "links_not_assessed_reason"),
        };
      }),
      coverage: list(r, "coverage").map((c) => {
        const state = text(c, "state");
        if (state !== "ASSESSED" && state !== "NOT_ASSESSED") throw new Error("The AI asset list has a coverage state this page does not know.");
        return {
          accountId: text(c, "connection_id"),
          kind: text(c, "kind"),
          assessed: state === "ASSESSED",
          reason: textOrNull(c, "reason"),
          simulated: c.simulated === true,
        };
      }),
    })),
  };
}

export async function fetchAiInventory(path: string): Promise<AiInventory> {
  return parseAiInventory(await apiGet<unknown>(path, "The AI asset list"));
}

export const aiAssetsPath = (account: string): string =>
  account ? `/api/aws/ai-assets?${new URLSearchParams({ account })}` : "/api/aws/ai-assets";

const BRANDS: Record<string, string> = { sagemaker: "SageMaker", bedrock: "Bedrock", agentcore: "AgentCore" };

export function kindLabel(kind: string): string {
  const [service, ...rest] = kind.split("_");
  return [BRANDS[service] ?? service, ...rest].join(" ");
}

const REASONS: Record<string, string> = {
  access_denied: "AWS refused the read",
  throttled: "AWS limited the requests",
  read_failed: "the read failed",
  unavailable_in_region: "not available in this region",
  not_offered_in_region: "AWS does not offer the service in this region",
  too_many_resources: "too many resources to list them all",
  not_scanned: "no scan has read it yet",
  connection_changed: "the connection now points at another AWS account than the last scan read",
};

export const reasonText = (reason: string | null): string =>
  reason ? REASONS[reason] ?? reason.replaceAll("_", " ") : "no reason given";

/** Why this account's assets may be missing, or null when nothing is known to be missing at account level. */
export function aiAccountNote(a: AiAccount): string | null {
  if (a.notAssessed) return `Not assessed: ${reasonText(a.notAssessed)}.`;
  if (a.regionListReason) return `The list of regions was not read (${reasonText(a.regionListReason)}), so regions not shown here are unknown.`;
  return null;
}

/** The unread kinds of a region, one line per account and reason. */
export function coverageGaps(region: AiRegion): Array<{ accountId: string; reason: string; kinds: string }> {
  const groups = new Map<string, { accountId: string; reason: string; kinds: string[] }>();
  for (const c of region.coverage) {
    if (c.assessed) continue;
    const key = `${c.accountId}|${c.reason}`;
    const g = groups.get(key) ?? { accountId: c.accountId, reason: reasonText(c.reason), kinds: [] };
    g.kinds.push(kindLabel(c.kind));
    groups.set(key, g);
  }
  return [...groups.values()].map((g) => ({ ...g, kinds: g.kinds.join(", ") }));
}

/** What to say when there is no region to show. */
export function aiEmptyText(accounts: AiAccount[]): { title: string; description: string } {
  if (accounts.length === 0) return { title: "No connected AWS accounts", description: "Connect an AWS account and scan it to see its AI assets here." };
  if (accounts.some((a) => aiAccountNote(a) !== null)) {
    return { title: "AI assets not assessed", description: "This does not mean there are none: at least one account has not been fully read." };
  }
  return { title: "Nothing read", description: "No scan has reported AI asset coverage for this selection, so it is not known whether there are any." };
}
