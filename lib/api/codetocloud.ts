import { ApiError, apiPost } from "./client";

/**
 * Code-to-cloud finding correlation (POST /api/codetocloud).
 * Request items match Go's untagged PascalCase structs; response uses snake_case tags with masked identifiers.
 */
export interface CodeFindingInput {
  Repo: string;
  File: string;
  Line: number;
  RuleID: string;
  ResourceKey: string;
  CheckID: string;
  Severity: string;
}

export interface CloudFindingInput {
  AccountID: string;
  Region: string;
  ResourceARN: string;
  CheckID: string;
  Severity: string;
  Status: string;
}

export interface CodeToCloudRequest {
  code?: CodeFindingInput[];
  cloud?: CloudFindingInput[];
}

export interface CodeRef {
  repo: string;
  file: string;
  line: number;
  ruleId: string;
}

export interface CloudRef {
  maskedAccount?: string;
  region?: string;
  resourceArn: string;
  status: string;
}

export interface Correlation {
  status: string;
  checkId: string;
  resourceKey: string;
  severity: string;
  code: CodeRef | null;
  cloud: CloudRef | null;
  summary: string;
}

export interface CodeToCloudReport {
  counts: Record<string, number>;
  correlations: Correlation[];
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

/** null when the answer is not the agreed shape. */
export function toCodeToCloudReport(body: unknown): CodeToCloudReport | null {
  if (!isObj(body)) return null;
  const { counts: rawCounts, correlations: rawCorrs } = body;
  if (!isObj(rawCounts) || !Array.isArray(rawCorrs)) return null;

  const counts: Record<string, number> = {};
  for (const [k, v] of Object.entries(rawCounts)) {
    if (!isCount(v)) return null;
    counts[k] = v;
  }

  const correlations: Correlation[] = [];
  for (const item of rawCorrs) {
    if (
      !isObj(item) ||
      !isStr(item.status) ||
      !isStr(item.check_id) ||
      !isStr(item.resource_key) ||
      !isStr(item.severity) ||
      !isStr(item.summary)
    ) {
      return null;
    }

    let code: CodeRef | null = null;
    if (item.code !== null && item.code !== undefined) {
      if (
        !isObj(item.code) ||
        !isStr(item.code.repo) ||
        !isStr(item.code.file) ||
        !isCount(item.code.line) ||
        !isStr(item.code.rule_id)
      ) {
        return null;
      }
      code = {
        repo: item.code.repo,
        file: item.code.file,
        line: item.code.line,
        ruleId: item.code.rule_id,
      };
    }

    let cloud: CloudRef | null = null;
    if (item.cloud !== null && item.cloud !== undefined) {
      if (!isObj(item.cloud) || !isStr(item.cloud.resource_arn) || !isStr(item.cloud.status)) {
        return null;
      }
      if (item.cloud.masked_account !== undefined && !isStr(item.cloud.masked_account)) return null;
      if (item.cloud.region !== undefined && !isStr(item.cloud.region)) return null;
      cloud = {
        ...(item.cloud.masked_account !== undefined ? { maskedAccount: item.cloud.masked_account } : {}),
        ...(item.cloud.region !== undefined ? { region: item.cloud.region } : {}),
        resourceArn: item.cloud.resource_arn,
        status: item.cloud.status,
      };
    }

    correlations.push({
      status: item.status,
      checkId: item.check_id,
      resourceKey: item.resource_key,
      severity: item.severity,
      code,
      cloud,
      summary: item.summary,
    });
  }

  return { counts, correlations };
}

export async function correlateCodeToCloud(req: CodeToCloudRequest): Promise<CodeToCloudReport> {
  const body = await apiPost<unknown>("/api/codetocloud", "correlate code and cloud findings", req);
  const parsed = toCodeToCloudReport(body);
  if (!parsed) {
    throw new ApiError(502, "code-to-cloud correlation could not be loaded: the answer could not be read");
  }
  return parsed;
}
