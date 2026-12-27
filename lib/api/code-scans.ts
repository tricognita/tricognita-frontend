import { ApiError, apiGet, mfaNeeded } from "./client";

/**
 * Code scans (GET/POST /api/code/scans): Infrastructure-as-Code, GitHub Actions workflows, secrets and dependencies
 * in submitted files. A file or value the scan could not read is NOT_ASSESSED or UNKNOWN and is shown as such, never
 * as clean.
 */

/** The largest file the API reads. */
export const MAX_UPLOAD_BYTES = 1024 * 1024;
export const SCAN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CodeScanStatus = "complete" | "partial" | "not_assessed";

export const CODE_FINDING_AREAS = ["iac", "workflow", "secret", "runner", "dependency"] as const;
export type CodeFindingArea = (typeof CODE_FINDING_AREAS)[number];

export interface CodeFile {
  path: string;
  kind: string;
  status: "ASSESSED" | "NOT_ASSESSED";
  reason?: string;
  checked: string[];
}

export interface CodeFinding {
  area: CodeFindingArea;
  status: "FAIL" | "UNKNOWN";
  rule_id: string;
  check_id?: string;
  control_id?: string;
  severity: string;
  title: string;
  detail: string;
  remediation: string;
  path: string;
  line?: number;
  resource_type?: string;
  resource_name?: string;
  fingerprint?: string;
}

export interface CodeScan {
  id: string;
  source: "upload" | "api_key" | "github";
  name: string;
  repository: string | null;
  commit: string | null;
  status: CodeScanStatus;
  failed: number;
  unknown: number;
  existing: number;
  truncated: boolean;
  resources_scanned: number;
  resources_unsupported: number;
  unsupported_resource_types: string[];
  created_by: string;
  created_at: string;
  files_total: number;
  files_not_assessed: number;
  files?: CodeFile[];
  findings?: CodeFinding[];
}

export interface DriftRow {
  address: string;
  resource_type: string;
  resource_uid: string;
  check_id: string;
  code: string;
  cloud: string;
  result: "changed" | "missing" | "same" | "not_assessed";
  reason?: string;
  scanned_at: string | null;
}

export interface CodeDrift {
  status: "assessed" | "partial" | "not_assessed";
  reason?: string;
  counts: Record<DriftRow["result"], number>;
  rows: DriftRow[];
  truncated: boolean;
}

export const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

const STATUSES: readonly unknown[] = ["complete", "partial", "not_assessed"];

export const isCodeScan = (v: unknown): v is CodeScan =>
  isObj(v) && typeof v.id === "string" && STATUSES.includes(v.status) && typeof v.failed === "number" && typeof v.unknown === "number";

export async function fetchCodeScans(): Promise<{ scans: CodeScan[]; more: boolean }> {
  const b = await apiGet<{ scans?: unknown; more?: unknown }>("/api/code/scans", "The list of code scans");
  if (!Array.isArray(b.scans) || !b.scans.every(isCodeScan)) throw new Error("The list of code scans is not readable.");
  return { scans: b.scans, more: b.more === true };
}

export async function fetchCodeScan(id: string): Promise<CodeScan> {
  const b = await apiGet<unknown>(`/api/code/scans/${encodeURIComponent(id)}`, "The code scan");
  if (!isCodeScan(b) || !Array.isArray(b.files)) throw new Error("The code scan is not readable.");
  return b;
}

export const fetchCodeDrift = (id: string): Promise<CodeDrift> =>
  apiGet<CodeDrift>(`/api/code/scans/${encodeURIComponent(id)}/drift`, "The comparison with your account");

const REFUSALS: Record<string, string> = {
  payload_too_large: "The file is larger than 1 MB. Send fewer files, or a zip file of the folders that matter.",
  archive_too_large: "The zip file unpacks to more than we read (2,000 files, 2 MB for one file, 10 MB in all).",
  unsafe_archive: "The zip file has a link or a path outside its own folder, so it was refused.",
  invalid_archive: "The zip file could not be opened.",
  empty_file: "The file is empty.",
  invalid_name: "The file name has characters that are not accepted.",
  daily_limit_reached: "Your organisation has reached the number of code scans for one day. Try again tomorrow.",
  busy: "Too many scans are running. Try again in a minute.",
  audit_unavailable: "The scan was not saved, because its audit record could not be written. Try again later.",
};

/** What to tell the person whose file was refused. */
export const refusalText = (code: string | undefined): string =>
  (code && REFUSALS[code]) || "The file was not scanned. Try again, and contact support if it keeps failing.";

export async function submitCode(file: File): Promise<CodeScan> {
  if (file.size > MAX_UPLOAD_BYTES) throw new ApiError(413, refusalText("payload_too_large"), "payload_too_large");
  let res: Response;
  try {
    res = await fetch(`/api/code/scans?${new URLSearchParams({ name: file.name })}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { Accept: "application/json", "Content-Type": "application/octet-stream" },
      body: file,
    });
  } catch (cause) {
    throw new ApiError(0, `The scan could not be reached: ${String(cause)}`);
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const code = isObj(body) && typeof body.error === "string" ? body.error : undefined;
    if (code === "mfa_required") throw new ApiError(res.status, mfaNeeded("scan code"), code);
    if (res.status === 401 || res.status === 403) throw new ApiError(res.status, "Your role does not allow scanning code.", code);
    throw new ApiError(res.status, refusalText(code), code);
  }
  if (!isCodeScan(body)) throw new Error("The scan ran, but its result could not be read. Look for it in the list.");
  return body;
}

export const KIND_LABEL: Record<string, string> = {
  terraform_plan: "Terraform plan",
  terraform_state: "Terraform state",
  cloudformation: "CloudFormation template",
  terraform_source: "Terraform source",
  github_workflow: "GitHub Actions workflow",
  git_history: "Git history",
  text: "Text",
  binary: "Not a text file",
  github_runners: "GitHub runners",
};
export const kindLabel = (k: string): string => KIND_LABEL[k] ?? k.replaceAll("_", " ");

export const AREA_LABEL: Record<string, string> = {
  iac: "Infrastructure code",
  workflow: "Pipeline",
  secret: "Secret",
  runner: "Runner",
  dependency: "Dependencies",
};

export const areaLabel = (a: string): string => AREA_LABEL[a] ?? "Other";

export const SOURCE_LABEL: Record<string, string> = { upload: "Uploaded", api_key: "API key", github: "GitHub" };

/** One line that never reads "nothing found" when something was not read. */
export function resultText(s: CodeScan): string {
  if (s.status === "not_assessed") return "Not assessed: no file could be read";
  const found = s.failed === 0 ? "No problems found" : s.failed === 1 ? "1 problem" : `${s.failed} problems`;
  const parts = [s.status === "partial" ? `${found} in what was read` : found];
  if (s.unknown > 0) parts.push(`${s.unknown} unknown`);
  if (s.files_not_assessed > 0) parts.push(`${s.files_not_assessed} of ${s.files_total} files not assessed`);
  return parts.join(" · ");
}

export const DRIFT_LABEL: Record<DriftRow["result"], string> = {
  changed: "Different",
  missing: "Not in the account",
  same: "Same",
  not_assessed: "Not assessed",
};
