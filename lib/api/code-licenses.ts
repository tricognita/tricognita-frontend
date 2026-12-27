import { ApiError, apiGet, apiSend } from "./client";
import { SCAN_ID, isObj } from "./code-scans";

/**
 * Software component licence rules and evaluated SBOM licences.
 * Matches API/code_license_policy.go and API/sbom/license.go:
 *   GET /api/code/license-policy
 *   PUT /api/code/license-policy
 *   GET /api/code/sboms/{id}/licenses?status=&cursor=&limit=
 *
 * When all three lists are empty the policy is off. An unconfigured, missing or unreadable licence is always
 * unknown, never allowed.
 */

export const LICENSE_POLICY_PATH = "/api/code/license-policy";
export const LICENSE_POLICY_BODY_LIMIT = 64 * 1024;
export const MAX_POLICY_IDS = 500;
export const MAX_POLICY_ID_LEN = 128;
export const SBOM_LICENSES_DEFAULT_LIMIT = 100;
export const SBOM_LICENSES_MAX_LIMIT = 200;

export const LICENSE_LIST_KEYS = ["allowed", "forbidden", "review"] as const;
export type LicenseListKey = (typeof LICENSE_LIST_KEYS)[number];

export const LICENSE_VERDICTS = ["allowed", "forbidden", "review", "unknown"] as const;
export type LicenseVerdict = (typeof LICENSE_VERDICTS)[number];

export interface LicensePolicyLists {
  allowed: string[];
  forbidden: string[];
  review: string[];
}

export interface LicensePolicy extends LicensePolicyLists {
  /** 0: no policy has ever been saved. */
  version: number;
  active: boolean;
  updated_by: string | null;
  updated_at: string | null;
}

export interface LicenseCounts {
  allowed: number;
  forbidden: number;
  review: number;
  unknown: number;
}

export interface SbomLicenseComponent {
  seq: number;
  name: string;
  version: string;
  type: string;
  purl: string;
  ecosystem: string;
  license: string;
  verdict: LicenseVerdict;
  reason: string;
}

export interface SbomLicensesPage {
  sbom_id: string;
  sbom_name: string;
  unread: number;
  policy_version: number;
  policy_active: boolean;
  status: "assessed" | "off";
  total: number;
  counts: LicenseCounts;
  components: SbomLicenseComponent[];
  next_cursor: string | null;
}

export interface RefusedLicenseId {
  id: string;
  lists: LicenseListKey[];
  issue: "invalid" | "reserved" | "overlap";
}

export interface LicensePolicyErrorInfo {
  message: string;
  refused: RefusedLicenseId[];
  overflowLists: LicenseListKey[];
  conflict: boolean;
  mfaRequired: boolean;
}

export const LIST_LABEL: Record<LicenseListKey, string> = {
  allowed: "Allowed",
  forbidden: "Forbidden",
  review: "Needs review",
};

export const VERDICT_LABEL: Record<LicenseVerdict, string> = {
  allowed: "Allowed",
  forbidden: "Forbidden",
  review: "Needs review",
  unknown: "Unknown",
};

/** Never maps an unknown or unexpected verdict to allowed. */
export const verdictLabel = (verdict: string): string =>
  (LICENSE_VERDICTS as readonly string[]).includes(verdict) ? VERDICT_LABEL[verdict as LicenseVerdict] : "Unknown";

export function verdictIntent(verdict: string): "success" | "danger" | "warning" | "neutral" {
  switch (verdict) {
    case "allowed":
      return "success";
    case "forbidden":
      return "danger";
    case "review":
      return "warning";
    default:
      return "neutral";
  }
}

export const REASON_LABEL: Record<string, string> = {
  policy_off: "No licence rules are set.",
  missing: "No licence is stated for this component.",
  unreadable: "Licence text could not be read as an SPDX expression.",
  matched_forbidden: "Matches a forbidden licence.",
  matched_review: "Matches a licence that needs review.",
  matched_allowed: "Matches an allowed licence.",
  not_in_policy: "Not listed in your licence rules.",
  exception_not_assessed: "Uses a licence exception (WITH), which is not assessed.",
};

export const reasonText = (reason: string): string => REASON_LABEL[reason] ?? "Reason not recognised.";

export function countForFilter(data: Pick<SbomLicensesPage, "total" | "counts">, status: LicenseVerdict | ""): number {
  if (status === "") return data.total;
  return data.counts[status];
}

// ── validation & BFF request planning ──────────────────────────────────────

const SPDX_ID_RE = /^[A-Za-z0-9][A-Za-z0-9.:+-]{0,127}$/;
const RESERVED_SPDX_TOKENS = new Set(["AND", "OR", "WITH", "NONE", "NOASSERTION"]);
const CURSOR_RE = /^[A-Za-z0-9_-]{1,32}$/;

const isStr = (v: unknown): v is string => typeof v === "string";
const isStrArray = (v: unknown): v is string[] => Array.isArray(v) && v.every(isStr);
const isNonNegInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;

export function validateLicensePolicy(b: unknown): string | null {
  if (!isObj(b)) return "not an object";
  if (!isNonNegInt(b.version) || typeof b.active !== "boolean") return "malformed licence policy";
  if (!isStrArray(b.allowed) || !isStrArray(b.forbidden) || !isStrArray(b.review)) return "malformed licence policy lists";
  if (!(b.updated_by === null || isStr(b.updated_by))) return "malformed updated_by";
  if (!(b.updated_at === null || isStr(b.updated_at))) return "malformed updated_at";
  return null;
}

function isLicenseCounts(v: unknown): v is LicenseCounts {
  return isObj(v) && isNonNegInt(v.allowed) && isNonNegInt(v.forbidden) && isNonNegInt(v.review) && isNonNegInt(v.unknown);
}

function isSbomLicenseComponent(v: unknown): v is SbomLicenseComponent {
  return (
    isObj(v) &&
    isNonNegInt(v.seq) &&
    [v.name, v.version, v.type, v.purl, v.ecosystem, v.license, v.reason].every(isStr) &&
    (LICENSE_VERDICTS as readonly unknown[]).includes(v.verdict)
  );
}

export function validateSbomLicensesPage(b: unknown): string | null {
  if (!isObj(b)) return "not an object";
  if (!isStr(b.sbom_id) || !isStr(b.sbom_name)) return "missing component list";
  if (!isNonNegInt(b.unread) || !isNonNegInt(b.policy_version) || typeof b.policy_active !== "boolean") {
    return "malformed policy state";
  }
  if (b.status !== "assessed" && b.status !== "off") return "malformed status";
  if (!isNonNegInt(b.total) || !isLicenseCounts(b.counts)) return "malformed counts";
  if (!Array.isArray(b.components) || !b.components.every(isSbomLicenseComponent)) return "malformed components";
  if (!(b.next_cursor === null || isStr(b.next_cursor))) return "malformed next_cursor";
  return null;
}

export type LicensePlan =
  | { ok: true; body: string }
  | { ok: false; status: number; error: string; message: string };

/** Keeps only the fields Go accepts (`version`, `allowed`, `forbidden`, `review`). SPDX checks run in Go. */
export function planLicensePolicyUpdate(input: unknown): LicensePlan {
  if (!isObj(input) || !isNonNegInt(input.version)) {
    return { ok: false, status: 400, error: "invalid_body", message: "Send a non-negative whole version number." };
  }
  const allowed = input.allowed ?? [];
  const forbidden = input.forbidden ?? [];
  const review = input.review ?? [];
  if (!isStrArray(allowed) || !isStrArray(forbidden) || !isStrArray(review)) {
    return { ok: false, status: 400, error: "invalid_body", message: "Each list must contain text identifiers." };
  }
  return {
    ok: true,
    body: JSON.stringify({
      version: input.version,
      allowed,
      forbidden,
      review,
    }),
  };
}

export type SbomLicensesPlan =
  | { ok: true; path: string }
  | { ok: false; status: number; error: string; message: string };

/** Validates the SBOM id and forwards only `status`, `cursor` and `limit`. */
export function planSbomLicensesRequest(id: string, url: string): SbomLicensesPlan {
  if (!SCAN_ID.test(id)) {
    return { ok: false, status: 400, error: "invalid_id", message: "Invalid component list id." };
  }
  const from = new URL(url).searchParams;
  const out = new URLSearchParams();

  const status = (from.get("status") ?? "").trim();
  if (status !== "") {
    if (!(LICENSE_VERDICTS as readonly string[]).includes(status)) {
      return { ok: false, status: 400, error: "invalid_filter", message: "Invalid status filter." };
    }
    out.set("status", status);
  }

  const cursor = from.get("cursor") ?? "";
  if (cursor !== "") {
    if (!CURSOR_RE.test(cursor)) {
      return { ok: false, status: 400, error: "invalid_cursor", message: "Invalid page cursor." };
    }
    out.set("cursor", cursor);
  }

  const limitRaw = from.get("limit") ?? "";
  if (limitRaw !== "") {
    if (!/^\d{1,3}$/.test(limitRaw)) {
      return { ok: false, status: 400, error: "invalid_filter", message: "Invalid limit filter." };
    }
    const n = Number(limitRaw);
    if (n < 1 || n > SBOM_LICENSES_MAX_LIMIT) {
      return { ok: false, status: 400, error: "invalid_filter", message: "Invalid limit filter." };
    }
    out.set("limit", String(n));
  }

  return {
    ok: true,
    path: `/api/code/sboms/${encodeURIComponent(id)}/licenses${out.size ? `?${out}` : ""}`,
  };
}

// ── browser fetchers ───────────────────────────────────────────────────────

function parsePolicy(body: unknown): LicensePolicy {
  const problem = validateLicensePolicy(body);
  if (problem) throw new ApiError(502, `licence rules: incomplete answer (${problem})`);
  return body as LicensePolicy;
}

export const fetchLicensePolicy = async (): Promise<LicensePolicy> =>
  parsePolicy(await apiGet<unknown>(LICENSE_POLICY_PATH, "licence rules"));

export const saveLicensePolicy = async (version: number, lists: LicensePolicyLists): Promise<LicensePolicy> =>
  parsePolicy(
    await apiSend<unknown>("PUT", LICENSE_POLICY_PATH, "save licence rules", {
      version,
      allowed: lists.allowed,
      forbidden: lists.forbidden,
      review: lists.review,
    }),
  );

export function sbomLicensesPath(
  id: string,
  opts: { status?: LicenseVerdict | ""; cursor?: string | null; limit?: number } = {},
): string {
  const q = new URLSearchParams();
  if (opts.status) q.set("status", opts.status);
  if (opts.cursor) q.set("cursor", opts.cursor);
  if (typeof opts.limit === "number") q.set("limit", String(opts.limit));
  return `/api/code/sboms/${encodeURIComponent(id)}/licenses${q.size ? `?${q}` : ""}`;
}

export async function fetchSbomLicenses(path: string): Promise<SbomLicensesPage> {
  const body = await apiGet<unknown>(path, "component licences");
  const problem = validateSbomLicensesPage(body);
  if (problem) throw new ApiError(502, `component licences: incomplete answer (${problem})`);
  return body as SbomLicensesPage;
}

// ── draft parsing & refusal explanation ────────────────────────────────────

/** Splits on new lines or commas only so expressions with spaces (like "MIT OR Apache-2.0") stay intact to be refused. */
export function parseLicenseListInput(text: string): string[] {
  return text
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

export const formatLicenseListInput = (ids: readonly string[]): string => ids.join("\n");

/**
 * Finds identifiers in `lists` that break the same rules as API/sbom/license.go so the UI can show which entries
 * caused a 400 invalid_license_id or overlapping_license_id refusal.
 */
export function findRefusedLicenseIds(code: string | undefined, lists: LicensePolicyLists): RefusedLicenseId[] {
  if (code === "invalid_license_id") {
    const out: RefusedLicenseId[] = [];
    const seen = new Set<string>();
    for (const key of LICENSE_LIST_KEYS) {
      for (const raw of lists[key]) {
        const id = raw.trim();
        const reserved = RESERVED_SPDX_TOKENS.has(id.toUpperCase());
        const badFormat = id.length === 0 || id.length > MAX_POLICY_ID_LEN || !SPDX_ID_RE.test(id);
        if (!reserved && !badFormat) continue;
        const k = `${key}:${id}`;
        if (seen.has(k)) continue;
        seen.add(k);
        out.push({ id, lists: [key], issue: reserved ? "reserved" : "invalid" });
      }
    }
    return out;
  }

  if (code === "overlapping_license_id") {
    const byLow = new Map<string, { id: string; lists: LicenseListKey[] }>();
    for (const key of LICENSE_LIST_KEYS) {
      for (const raw of lists[key]) {
        const id = raw.trim();
        if (!id) continue;
        const low = id.toLowerCase();
        const existing = byLow.get(low);
        if (!existing) {
          byLow.set(low, { id, lists: [key] });
        } else if (!existing.lists.includes(key)) {
          existing.lists.push(key);
        }
      }
    }
    const out: RefusedLicenseId[] = [];
    for (const entry of byLow.values()) {
      if (entry.lists.length > 1) {
        out.push({ id: entry.id, lists: entry.lists, issue: "overlap" });
      }
    }
    return out;
  }

  return [];
}

export function licensePolicyError(e: unknown, submitted?: LicensePolicyLists): LicensePolicyErrorInfo {
  const code = e instanceof ApiError ? e.code : undefined;
  const status = e instanceof ApiError ? e.status : 0;
  const empty: LicensePolicyErrorInfo = {
    message: "",
    refused: [],
    overflowLists: [],
    conflict: false,
    mfaRequired: false,
  };

  if (code === "version_conflict" || status === 409) {
    return {
      ...empty,
      conflict: true,
      message: "Someone else changed the licence rules while you were editing. Reload the current rules, then make your change again.",
    };
  }
  if (code === "mfa_required") {
    return {
      ...empty,
      mfaRequired: true,
      message: "Changing licence rules needs a sign-in with two-step verification. Set it up under Account security, then sign in again.",
    };
  }
  if (code === "organisation_admin_only" || status === 401 || status === 403) {
    return { ...empty, message: "Only an administrator with two-step verification can change licence rules." };
  }
  if (code === "invalid_license_id") {
    const refused = submitted ? findRefusedLicenseIds(code, submitted) : [];
    return {
      ...empty,
      refused,
      message:
        refused.length > 0
          ? "The API refused these identifiers. Use single SPDX identifiers only, not AND, OR, WITH, NONE or NOASSERTION."
          : "The API refused one or more identifiers, but did not list which ones. Check that every entry is a single SPDX identifier.",
    };
  }
  if (code === "overlapping_license_id") {
    const refused = submitted ? findRefusedLicenseIds(code, submitted) : [];
    return {
      ...empty,
      refused,
      message:
        refused.length > 0
          ? "The API refused this change because these identifiers appear in more than one list."
          : "The API refused this change because an identifier appears in more than one list, but did not list which one.",
    };
  }
  if (code === "too_many_license_ids") {
    const overflowLists = submitted ? LICENSE_LIST_KEYS.filter((k) => submitted[k].length > MAX_POLICY_IDS) : [];
    return {
      ...empty,
      overflowLists,
      message: `Each list can have at most ${MAX_POLICY_IDS} identifiers.`,
    };
  }
  if (code === "payload_too_large" || status === 413) {
    return { ...empty, message: "The rules are too large to save. Remove some entries and try again." };
  }
  if (code === "audit_unavailable" || status === 503) {
    return { ...empty, message: "The change was not saved because auditing is unavailable. Try again shortly." };
  }
  if (code === "invalid_body" || status === 400) {
    return { ...empty, message: "The change was not accepted. Reload the rules and try again." };
  }
  return { ...empty, message: "We could not confirm that the change was saved. Reload to check before trying again." };
}
