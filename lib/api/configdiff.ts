import { ApiError, apiPost } from "./client";

/**
 * Deterministic AWS Config snapshot diff (POST /api/configdiff).
 * Compares ordered before/after configuration items without mutating anything.
 */
export interface ConfigRelationship {
  resourceType: string;
  resourceId: string;
  relationshipName: string;
}

export interface ConfigItem {
  resourceType: string;
  resourceId: string;
  region: string;
  configuration: Record<string, unknown>;
  tags?: Record<string, string>;
  relationships?: ConfigRelationship[];
}

export interface ConfigDiffRequest {
  before?: ConfigItem[];
  after?: ConfigItem[];
}

export interface FieldDiff {
  path: string;
  kind: string;
  before?: unknown;
  after?: unknown;
}

export interface ResourceDiff {
  resourceType: string;
  resourceId: string;
  region: string;
  kind: string;
  fieldDiffs: FieldDiff[];
}

export interface ConfigDiffResult {
  diffs: ResourceDiff[];
  count: number;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

/** null when the answer is not the agreed shape or count disagrees with diffs.length. */
export function toConfigDiffResult(body: unknown): ConfigDiffResult | null {
  if (!isObj(body)) return null;
  const { diffs: rawDiffs, count } = body;
  if (!Array.isArray(rawDiffs) || !isCount(count) || count !== rawDiffs.length) return null;

  const diffs: ResourceDiff[] = [];
  for (const item of rawDiffs) {
    if (!isObj(item)) return null;
    if (!isStr(item.resourceType) || !isStr(item.resourceId) || !isStr(item.region) || !isStr(item.kind)) {
      return null;
    }
    const rawFields = item.fieldDiffs;
    const fieldDiffs: FieldDiff[] = [];
    if (rawFields !== undefined && rawFields !== null) {
      if (!Array.isArray(rawFields)) return null;
      for (const f of rawFields) {
        if (!isObj(f) || !isStr(f.path) || !isStr(f.kind)) return null;
        fieldDiffs.push({
          path: f.path,
          kind: f.kind,
          ...(Object.prototype.hasOwnProperty.call(f, "before") ? { before: f.before } : {}),
          ...(Object.prototype.hasOwnProperty.call(f, "after") ? { after: f.after } : {}),
        });
      }
    }
    diffs.push({
      resourceType: item.resourceType,
      resourceId: item.resourceId,
      region: item.region,
      kind: item.kind,
      fieldDiffs,
    });
  }
  return { diffs, count };
}

export async function diffConfigs(req: ConfigDiffRequest): Promise<ConfigDiffResult> {
  const body = await apiPost<unknown>("/api/configdiff", "compare configuration snapshots", req);
  const parsed = toConfigDiffResult(body);
  if (!parsed) {
    throw new ApiError(502, "configuration diff could not be loaded: the answer could not be read");
  }
  return parsed;
}
