import { ApiError, apiPost } from "./client";

/**
 * Dry-run IaC patch preview (POST /api/iacpatch/preview).
 * Generates a deterministic unified diff against a bounded template allowlist without applying changes.
 */
export interface IaCPatchPreviewRequest {
  template: string;
  file_path: string;
  resource_name: string;
  content: string;
}

export interface IaCPatchProposal {
  template: string;
  filePath: string;
  resourceType: string;
  resourceName: string;
  unifiedDiff: string;
  beforeSha256: string;
  afterSha256: string;
  changed: boolean;
  dryRun: true;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";

/**
 * null when the answer is not the agreed shape or DryRun is not strictly true:
 * this preview surface must never accept a non-dry-run response.
 */
export function toIaCPatchProposal(body: unknown): IaCPatchProposal | null {
  if (!isObj(body)) return null;
  const {
    Template,
    FilePath,
    ResourceType,
    ResourceName,
    UnifiedDiff,
    BeforeSHA256,
    AfterSHA256,
    Changed,
    DryRun,
  } = body;
  if (
    !isStr(Template) ||
    !Template.trim() ||
    !isStr(FilePath) ||
    !isStr(ResourceType) ||
    !isStr(ResourceName) ||
    !isStr(UnifiedDiff) ||
    !isStr(BeforeSHA256) ||
    !isStr(AfterSHA256) ||
    typeof Changed !== "boolean" ||
    DryRun !== true
  ) {
    return null;
  }
  return {
    template: Template,
    filePath: FilePath,
    resourceType: ResourceType,
    resourceName: ResourceName,
    unifiedDiff: UnifiedDiff,
    beforeSha256: BeforeSHA256,
    afterSha256: AfterSHA256,
    changed: Changed,
    dryRun: true,
  };
}

export async function previewIaCPatch(req: IaCPatchPreviewRequest): Promise<IaCPatchProposal> {
  const body = await apiPost<unknown>("/api/iacpatch/preview", "preview IaC patch", req);
  const parsed = toIaCPatchProposal(body);
  if (!parsed) {
    throw new ApiError(502, "IaC patch preview could not be loaded: the answer could not be read");
  }
  return parsed;
}
