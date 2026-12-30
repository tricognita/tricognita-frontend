import { ApiError } from "./client";

/**
 * Raw Terraform HCL snippet scan (POST /api/codescan/hcl).
 * Sends raw HCL text (not JSON-wrapped) and validates the structured findings response.
 */
export interface HCLFinding {
  ruleId: string;
  severity: string;
  resourceType: string;
  resourceName: string;
  line: number;
  message: string;
}

export interface CodeScanHCLResult {
  findings: HCLFinding[];
  count: number;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

/** null when the answer is malformed or count disagrees with findings.length. */
export function toCodeScanHCLResult(body: unknown): CodeScanHCLResult | null {
  if (!isObj(body)) return null;
  const { findings: rawFindings, count } = body;
  if (!Array.isArray(rawFindings) || !isCount(count) || count !== rawFindings.length) return null;

  const findings: HCLFinding[] = [];
  for (const f of rawFindings) {
    if (!isObj(f)) return null;
    if (
      !isStr(f.rule_id) ||
      !isStr(f.severity) ||
      !isStr(f.resource_type) ||
      !isStr(f.resource_name) ||
      !isCount(f.line) ||
      !isStr(f.message)
    ) {
      return null;
    }
    findings.push({
      ruleId: f.rule_id,
      severity: f.severity,
      resourceType: f.resource_type,
      resourceName: f.resource_name,
      line: f.line,
      message: f.message,
    });
  }
  return { findings, count };
}

export async function scanHCL(hcl: string): Promise<CodeScanHCLResult> {
  let res: Response;
  try {
    res = await fetch("/api/codescan/hcl", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "text/plain; charset=utf-8", Accept: "application/json" },
      body: hcl,
    });
  } catch (cause) {
    throw new ApiError(0, `HCL scan could not be reached: ${String(cause)}`);
  }
  if (!res.ok) {
    let detail = `${res.status}`;
    let code: string | undefined;
    try {
      const errBody = (await res.json()) as { error?: unknown; message?: unknown };
      if (isStr(errBody.error)) code = errBody.error;
      if (isStr(errBody.message)) detail = errBody.message;
      else if (isStr(errBody.error)) detail = errBody.error;
    } catch {
      // Non-JSON error body keeps status code only.
    }
    throw new ApiError(res.status, `HCL scan failed: ${detail}`, code);
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new ApiError(502, "HCL scan could not be loaded: the answer could not be read");
  }
  const parsed = toCodeScanHCLResult(body);
  if (!parsed) {
    throw new ApiError(502, "HCL scan could not be loaded: the answer could not be read");
  }
  return parsed;
}
