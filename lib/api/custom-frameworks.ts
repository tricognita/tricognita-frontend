import { NotImplementedError } from "@/lib/data/types";
import { NOT_ASSESSED_REASON, type ControlStatus, type NotAssessedReason } from "@/lib/domain";
import { ApiError, apiGet, apiSend } from "./client";

/**
 * Custom compliance frameworks (API/custom_frameworks.go).
 *
 *   GET    /api/compliance/custom-frameworks       list (scan:read)
 *   POST   /api/compliance/custom-frameworks       create (scan:execute, ADMIN + MFA)
 *   GET    /api/compliance/custom-frameworks/{id}  detail with calculated results (scan:read)
 *   PUT    /api/compliance/custom-frameworks/{id}  replace framework (scan:execute, ADMIN + MFA)
 *   DELETE /api/compliance/custom-frameworks/{id}  delete (scan:execute, ADMIN + MFA)
 */

export const CUSTOM_FRAMEWORKS_PATH = "/api/compliance/custom-frameworks";

export const CF_MAX_PER_TENANT = 20;
export const CF_MAX_SECTIONS = 500;
export const CF_MAX_REQUIREMENTS = 500;
export const CF_MAX_CONTROLS_PER_REQ = 50;
export const CF_MAX_BODY_BYTES = 1024 * 1024; // 1 MiB, matches Go maxBodyBytes

export const CF_NAME_MAX = 120;
export const CF_VERSION_MAX = 40;
export const CF_DESC_MAX = 2000;
export const CF_REQ_ID_MAX = 80;
export const CF_REQ_TITLE_MAX = 200;

export const CF_REASON_NO_LINKED_CONTROLS = "NO_LINKED_CONTROLS";

export interface CustomFrameworkListItem {
  id: string;
  name: string;
  version: string;
  description: string;
  requirements_count: number;
  created_at: string;
  updated_at: string;
}

export interface CustomFrameworkControlResult {
  id: string;
  name?: string;
  status: string;
  not_assessed_reason?: string;
  resources_in_scope: number;
  resources_failing: number;
  last_assessed?: string;
}

export interface CustomFrameworkRequirement {
  id: string;
  title: string;
  description: string;
  control_ids: string[];
  status: string;
  not_assessed_reason?: string;
  last_assessed?: string;
  controls: CustomFrameworkControlResult[];
}

export interface CustomFrameworkSection {
  title: string;
  description: string;
  requirements: CustomFrameworkRequirement[];
}

export interface CustomFrameworkSummary {
  requirements_total: number;
  requirements_passing: number;
  requirements_failing: number;
  requirements_drifted: number;
  requirements_not_assessed: number;
}

export interface CustomFrameworkDetail {
  id: string;
  name: string;
  version: string;
  description: string;
  sections: CustomFrameworkSection[];
  summary: CustomFrameworkSummary;
  created_at: string;
  updated_at: string;
}

export interface CustomFrameworkRequirementInput {
  id: string;
  title: string;
  description: string;
  control_ids: string[];
}

export interface CustomFrameworkSectionInput {
  title: string;
  description: string;
  requirements: CustomFrameworkRequirementInput[];
}

export interface CustomFrameworkInput {
  name: string;
  version: string;
  description: string;
  sections: CustomFrameworkSectionInput[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROOT_KEYS = new Set(["name", "version", "description", "sections"]);
const SECTION_KEYS = new Set(["title", "description", "requirements"]);
const REQ_KEYS = new Set(["id", "title", "description", "control_ids"]);
const KNOWN_STATUSES = new Set<ControlStatus>(["PASS", "FAIL", "DRIFTED", "VERIFYING", "EXCEPTION", "NOT_ASSESSED"]);

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
const runeCount = (s: string): number => [...s].length;

/** Unknown statuses are never treated as passing. */
export function normalizeFrameworkStatus(raw: string | undefined | null): ControlStatus {
  if (raw && KNOWN_STATUSES.has(raw as ControlStatus)) return raw as ControlStatus;
  return "NOT_ASSESSED";
}

/** Narrow reason to domain NotAssessedReason only when it matches one of the domain's codes. */
export function toDomainNotAssessedReason(raw: string | undefined): NotAssessedReason | undefined {
  if (!raw) return undefined;
  return raw in NOT_ASSESSED_REASON ? (raw as NotAssessedReason) : undefined;
}

/** Plain-English explanation for any NOT_ASSESSED reason emitted by custom_frameworks.go. */
export function notAssessedReasonText(raw: string | undefined): string {
  if (!raw) return "No conclusive result has been recorded.";
  if (raw === CF_REASON_NO_LINKED_CONTROLS) return "No controls are linked to this requirement.";
  if (raw in NOT_ASSESSED_REASON) return NOT_ASSESSED_REASON[raw as NotAssessedReason];
  return `Not assessed (${raw})`;
}

export function validateCustomFrameworkListItem(v: unknown): string | null {
  const ok =
    isObj(v) &&
    isStr(v.id) &&
    isStr(v.name) &&
    isStr(v.version) &&
    isStr(v.description) &&
    isCount(v.requirements_count) &&
    isStr(v.created_at) &&
    isStr(v.updated_at);
  return ok ? null : "malformed custom framework item";
}

export function validateCustomFrameworkList(b: unknown): string | null {
  if (!isObj(b) || !Array.isArray(b.frameworks)) return "missing list of custom frameworks";
  return b.frameworks.map(validateCustomFrameworkListItem).find((p) => p !== null) ?? null;
}

export function validateCustomFrameworkControlResult(v: unknown): string | null {
  const ok =
    isObj(v) &&
    isStr(v.id) &&
    (v.name === undefined || isStr(v.name)) &&
    isStr(v.status) &&
    (v.not_assessed_reason === undefined || isStr(v.not_assessed_reason)) &&
    isCount(v.resources_in_scope) &&
    isCount(v.resources_failing) &&
    (v.last_assessed === undefined || isStr(v.last_assessed));
  return ok ? null : "malformed control result";
}

export function validateCustomFrameworkRequirement(v: unknown): string | null {
  if (
    !isObj(v) ||
    !isStr(v.id) ||
    !isStr(v.title) ||
    !isStr(v.description) ||
    !Array.isArray(v.control_ids) ||
    !v.control_ids.every(isStr) ||
    !isStr(v.status) ||
    !(v.not_assessed_reason === undefined || isStr(v.not_assessed_reason)) ||
    !(v.last_assessed === undefined || isStr(v.last_assessed)) ||
    !Array.isArray(v.controls)
  ) {
    return "malformed requirement";
  }
  return v.controls.map(validateCustomFrameworkControlResult).find((p) => p !== null) ?? null;
}

export function validateCustomFrameworkSection(v: unknown): string | null {
  if (!isObj(v) || !isStr(v.title) || !isStr(v.description) || !Array.isArray(v.requirements)) {
    return "malformed section";
  }
  return v.requirements.map(validateCustomFrameworkRequirement).find((p) => p !== null) ?? null;
}

export function validateCustomFrameworkSummary(v: unknown): string | null {
  const ok =
    isObj(v) &&
    isCount(v.requirements_total) &&
    isCount(v.requirements_passing) &&
    isCount(v.requirements_failing) &&
    isCount(v.requirements_drifted) &&
    isCount(v.requirements_not_assessed);
  return ok ? null : "malformed summary";
}

export function validateCustomFrameworkDetail(b: unknown): string | null {
  if (
    !isObj(b) ||
    !isStr(b.id) ||
    !isStr(b.name) ||
    !isStr(b.version) ||
    !isStr(b.description) ||
    !Array.isArray(b.sections) ||
    !isStr(b.created_at) ||
    !isStr(b.updated_at)
  ) {
    return "malformed custom framework";
  }
  const summaryProblem = validateCustomFrameworkSummary(b.summary);
  if (summaryProblem) return summaryProblem;
  return b.sections.map(validateCustomFrameworkSection).find((p) => p !== null) ?? null;
}

function cleanText(raw: unknown, max: number, required: boolean, label: string): { ok: true; value: string } | { ok: false; error: string } {
  if (raw === undefined) {
    if (required) return { ok: false, error: `${label} is required.` };
    return { ok: true, value: "" };
  }
  if (!isStr(raw)) return { ok: false, error: `${label} must be text.` };
  if (raw.includes("\0")) return { ok: false, error: `${label} contains an invalid character.` };
  const value = raw.trim();
  const len = runeCount(value);
  if (required && len === 0) return { ok: false, error: `${label} is required.` };
  if (len > max) return { ok: false, error: `${label} must be ${max} characters or fewer.` };
  return { ok: true, value };
}

function checkAllowedKeys(obj: Record<string, unknown>, allowed: Set<string>, where: string): string | null {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return `Unknown field "${key}" in ${where}.`;
  }
  return null;
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Validates and cleans a framework write payload in the exact shape API/custom_frameworks.go accepts.
 * Pass `knownControlIds` (from the loaded catalogue) to catch unknown control IDs before sending.
 */
export function validateCustomFrameworkInput(
  input: unknown,
  knownControlIds?: ReadonlySet<string>,
): ValidationResult<CustomFrameworkInput> {
  if (!isObj(input)) return { ok: false, error: "Framework must be a JSON object." };
  const rootKeyErr = checkAllowedKeys(input, ROOT_KEYS, "framework");
  if (rootKeyErr) return { ok: false, error: rootKeyErr };

  const name = cleanText(input.name, CF_NAME_MAX, true, "Name");
  if (!name.ok) return name;
  const version = cleanText(input.version, CF_VERSION_MAX, false, "Version");
  if (!version.ok) return version;
  const description = cleanText(input.description, CF_DESC_MAX, false, "Description");
  if (!description.ok) return description;

  if (input.sections !== undefined && !Array.isArray(input.sections)) {
    return { ok: false, error: "sections must be a list." };
  }
  const rawSections = input.sections ?? [];
  if (rawSections.length > CF_MAX_SECTIONS) {
    return { ok: false, error: `A framework may have at most ${CF_MAX_SECTIONS} sections.` };
  }

  const seenReqIds = new Set<string>();
  let totalReqs = 0;
  const sections: CustomFrameworkSectionInput[] = [];

  for (let si = 0; si < rawSections.length; si++) {
    const rawSec = rawSections[si];
    const secLabel = `section ${si + 1}`;
    if (!isObj(rawSec)) return { ok: false, error: `${secLabel} must be an object.` };
    const secKeyErr = checkAllowedKeys(rawSec, SECTION_KEYS, secLabel);
    if (secKeyErr) return { ok: false, error: secKeyErr };

    const secTitle = cleanText(rawSec.title, CF_NAME_MAX, true, `Title of ${secLabel}`);
    if (!secTitle.ok) return secTitle;
    const secDesc = cleanText(rawSec.description, CF_DESC_MAX, false, `Description of ${secLabel}`);
    if (!secDesc.ok) return secDesc;

    if (rawSec.requirements !== undefined && !Array.isArray(rawSec.requirements)) {
      return { ok: false, error: `requirements in ${secLabel} must be a list.` };
    }
    const rawReqs = rawSec.requirements ?? [];
    const requirements: CustomFrameworkRequirementInput[] = [];

    for (let ri = 0; ri < rawReqs.length; ri++) {
      totalReqs++;
      if (totalReqs > CF_MAX_REQUIREMENTS) {
        return { ok: false, error: `A framework may have at most ${CF_MAX_REQUIREMENTS} requirements in total.` };
      }
      const rawReq = rawReqs[ri];
      const reqLabel = `requirement ${ri + 1} in ${secLabel}`;
      if (!isObj(rawReq)) return { ok: false, error: `${reqLabel} must be an object.` };
      const reqKeyErr = checkAllowedKeys(rawReq, REQ_KEYS, reqLabel);
      if (reqKeyErr) return { ok: false, error: reqKeyErr };

      const reqId = cleanText(rawReq.id, CF_REQ_ID_MAX, true, `ID of ${reqLabel}`);
      if (!reqId.ok) return reqId;
      const lowerId = reqId.value.toLowerCase();
      if (seenReqIds.has(lowerId)) {
        return { ok: false, error: `Duplicate requirement ID "${reqId.value}". Each requirement ID must be unique.` };
      }
      seenReqIds.add(lowerId);

      const reqTitle = cleanText(rawReq.title, CF_REQ_TITLE_MAX, true, `Title of ${reqLabel}`);
      if (!reqTitle.ok) return reqTitle;
      const reqDesc = cleanText(rawReq.description, CF_DESC_MAX, false, `Description of ${reqLabel}`);
      if (!reqDesc.ok) return reqDesc;

      if (rawReq.control_ids !== undefined && !Array.isArray(rawReq.control_ids)) {
        return { ok: false, error: `control_ids in ${reqLabel} must be a list.` };
      }
      const rawControlIds = rawReq.control_ids ?? [];
      if (rawControlIds.length > CF_MAX_CONTROLS_PER_REQ) {
        return { ok: false, error: `${reqLabel} may link at most ${CF_MAX_CONTROLS_PER_REQ} controls.` };
      }

      const seenCtl = new Set<string>();
      const control_ids: string[] = [];
      for (let ci = 0; ci < rawControlIds.length; ci++) {
        const rawCid = rawControlIds[ci];
        if (!isStr(rawCid)) return { ok: false, error: `Control ID ${ci + 1} in ${reqLabel} must be text.` };
        if (rawCid.includes("\0")) return { ok: false, error: `Control ID ${ci + 1} in ${reqLabel} contains an invalid character.` };
        const cid = rawCid.trim();
        if (!cid) return { ok: false, error: `Control ID ${ci + 1} in ${reqLabel} cannot be empty.` };
        if (seenCtl.has(cid)) return { ok: false, error: `Duplicate control ID "${cid}" in ${reqLabel}.` };
        if (knownControlIds && !knownControlIds.has(cid)) {
          return { ok: false, error: `Unknown control ID "${cid}" in ${reqLabel}. Pick controls from the catalogue.` };
        }
        seenCtl.add(cid);
        control_ids.push(cid);
      }

      requirements.push({ id: reqId.value, title: reqTitle.value, description: reqDesc.value, control_ids });
    }

    sections.push({ title: secTitle.value, description: secDesc.value, requirements });
  }

  return {
    ok: true,
    value: { name: name.value, version: version.value, description: description.value, sections },
  };
}

/** Parses and validates pasted JSON before it touches the form or the API. */
export function parseCustomFrameworkJson(
  raw: string,
  knownControlIds?: ReadonlySet<string>,
): ValidationResult<CustomFrameworkInput> {
  if (raw.trim() === "") return { ok: false, error: "Paste JSON first." };
  if (new TextEncoder().encode(raw).byteLength > CF_MAX_BODY_BYTES) {
    return { ok: false, error: "JSON is too large (limit is 1 MiB)." };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "Could not read JSON. Check commas, quotes and brackets." };
  }
  return validateCustomFrameworkInput(parsed, knownControlIds);
}

export type CustomFrameworkPlan = { ok: true; path: string; body?: string } | { ok: false; status: number; message: string };

/** What the BFF may send upstream: a valid UUID for item routes and only known fields. */
export function planCustomFrameworkChange(
  method: "POST" | "PUT" | "DELETE",
  id: string,
  input: unknown,
): CustomFrameworkPlan {
  if (method !== "POST" && !UUID.test(id)) {
    return { ok: false, status: 404, message: "Framework not found." };
  }
  const path = method === "POST" ? CUSTOM_FRAMEWORKS_PATH : `${CUSTOM_FRAMEWORKS_PATH}/${id.toLowerCase()}`;
  if (method === "DELETE") return { ok: true, path };
  const check = validateCustomFrameworkInput(input);
  if (!check.ok) return { ok: false, status: 400, message: check.error };
  const body = JSON.stringify(check.value);
  if (new TextEncoder().encode(body).byteLength > CF_MAX_BODY_BYTES) {
    return { ok: false, status: 413, message: "The framework is too large (limit is 1 MiB)." };
  }
  return { ok: true, path, body };
}

export function toCustomFrameworkInput(detail: CustomFrameworkDetail): CustomFrameworkInput {
  return {
    name: detail.name,
    version: detail.version,
    description: detail.description,
    sections: detail.sections.map((s) => ({
      title: s.title,
      description: s.description,
      requirements: s.requirements.map((r) => ({
        id: r.id,
        title: r.title,
        description: r.description,
        control_ids: [...r.control_ids],
      })),
    })),
  };
}

export async function fetchCustomFrameworks(): Promise<CustomFrameworkListItem[]> {
  const b = await apiGet<unknown>(CUSTOM_FRAMEWORKS_PATH, "custom frameworks");
  const problem = validateCustomFrameworkList(b);
  if (problem) throw new ApiError(502, `custom frameworks: incomplete answer (${problem})`);
  return (b as { frameworks: CustomFrameworkListItem[] }).frameworks;
}

export async function fetchCustomFramework(id: string): Promise<CustomFrameworkDetail> {
  let b: unknown;
  try {
    b = await apiGet<unknown>(`${CUSTOM_FRAMEWORKS_PATH}/${encodeURIComponent(id)}`, "this custom framework");
  } catch (e) {
    if (e instanceof NotImplementedError) {
      throw new ApiError(404, "This framework no longer exists.", "not_found");
    }
    throw e;
  }
  const problem = validateCustomFrameworkDetail(b);
  if (problem) throw new ApiError(502, `custom framework: incomplete answer (${problem})`);
  return b as CustomFrameworkDetail;
}

export async function createCustomFramework(input: CustomFrameworkInput): Promise<CustomFrameworkDetail> {
  const b = await apiSend<unknown>("POST", CUSTOM_FRAMEWORKS_PATH, "create the custom framework", input);
  const problem = validateCustomFrameworkDetail(b);
  if (problem) throw new ApiError(502, `custom framework: incomplete answer (${problem})`);
  return b as CustomFrameworkDetail;
}

export async function updateCustomFramework(id: string, input: CustomFrameworkInput): Promise<CustomFrameworkDetail> {
  const b = await apiSend<unknown>(
    "PUT",
    `${CUSTOM_FRAMEWORKS_PATH}/${encodeURIComponent(id)}`,
    "save the custom framework",
    input,
  );
  const problem = validateCustomFrameworkDetail(b);
  if (problem) throw new ApiError(502, `custom framework: incomplete answer (${problem})`);
  return b as CustomFrameworkDetail;
}

export async function deleteCustomFramework(id: string): Promise<void> {
  const b = await apiSend<unknown>(
    "DELETE",
    `${CUSTOM_FRAMEWORKS_PATH}/${encodeURIComponent(id)}`,
    "delete the custom framework",
  );
  if (!isObj(b) || b.deleted !== true) {
    throw new ApiError(502, "We could not confirm that the framework was deleted.");
  }
}

export function customFrameworkErrorText(e: unknown): string {
  const code = e instanceof ApiError ? (e.code ?? "") : "";
  const msg = e instanceof ApiError ? e.message : "";
  const combined = `${code} ${msg}`;
  const status = e instanceof ApiError ? e.status : 0;

  if (code === "name_taken" || combined.includes("name_taken")) {
    return "A framework with that name already exists. Choose a different name.";
  }
  if (code === "framework_limit_reached" || combined.includes("framework_limit_reached")) {
    return `Your organisation has reached the limit of ${CF_MAX_PER_TENANT} custom frameworks. Delete one first.`;
  }
  if (code === "mfa_required") {
    return "Sign in with your authenticator code to change custom frameworks. Set it up under Account security if you have none, then sign in again.";
  }
  if (code === "organisation_admin_only") {
    return "Only an administrator can create, change, or delete custom frameworks.";
  }
  if (code === "invalid_name") return `Name is required and must be ${CF_NAME_MAX} characters or fewer.`;
  if (code === "invalid_version") return `Version must be ${CF_VERSION_MAX} characters or fewer.`;
  if (code === "invalid_description") return `Description must be ${CF_DESC_MAX} characters or fewer.`;
  if (code === "too_many_sections") return `A framework may have at most ${CF_MAX_SECTIONS} sections.`;
  if (code === "invalid_section_title") return `Each section title is required and must be ${CF_NAME_MAX} characters or fewer.`;
  if (code === "invalid_section_description") return `Each section description must be ${CF_DESC_MAX} characters or fewer.`;
  if (code === "too_many_requirements") return `A framework may have at most ${CF_MAX_REQUIREMENTS} requirements in total.`;
  if (code === "invalid_requirement_id") return `Each requirement ID is required and must be ${CF_REQ_ID_MAX} characters or fewer.`;
  if (code === "duplicate_requirement_id") return "Each requirement ID must be unique across the framework.";
  if (code === "invalid_requirement_title") return `Each requirement title is required and must be ${CF_REQ_TITLE_MAX} characters or fewer.`;
  if (code === "invalid_requirement_description") return `Each requirement description must be ${CF_DESC_MAX} characters or fewer.`;
  if (code === "too_many_controls") return `Each requirement may link at most ${CF_MAX_CONTROLS_PER_REQ} controls.`;
  if (code === "unknown_control_id") return "One of the linked control IDs is not in the catalogue.";
  if (code === "duplicate_control_id") return "The same control cannot be linked twice to one requirement.";
  if (code === "invalid_body" || status === 400) return "The framework was not accepted. Check all fields and try again.";
  if (code === "payload_too_large" || status === 413) return "The framework is too large (limit is 1 MiB).";
  if (code === "audit_unavailable" || status === 503) return "The audit log is unavailable right now, so changes are paused. Try again shortly.";
  if (status === 401 || status === 403) return "You do not have permission to change custom frameworks.";
  if (code === "not_found" || status === 404) return "This framework no longer exists. Reload the list.";
  if (status === 429) return "Too many requests. Wait a moment and try again.";
  return "We could not confirm that the change was saved. Reload to check before trying again.";
}
