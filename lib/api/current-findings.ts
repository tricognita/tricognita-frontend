import type { Finding, RemediationStep, Severity } from "@/lib/domain";
import { ApiError, apiGet, apiSend } from "./client";
import { validateAssigned, validateOwnership, type AssignedOwner, type FindingOwnership, type OwnershipUpdate } from "./finding-ownership";
import { validateSla, type FindingSla } from "./finding-sla";
import { NotImplementedError } from "@/lib/data/types";

/**
 * Findings, as the API defines them (API_CONTRACTS.md, W2): one row of `current_findings`, served by
 * GET /api/findings and GET /api/findings/{id}. One request per page; there is no per-control fan-out.
 *
 * Nothing here invents data. A finding that was not assessed is never shown as passing, an excepted
 * finding carries its exception expiry, and identifiers arrive already masked (never rebuilt here).
 */

export type ApiFindingStatus = "open" | "fixed" | "not_assessed" | "excepted";
export const API_FINDING_STATUSES: readonly ApiFindingStatus[] = ["open", "fixed", "not_assessed", "excepted"];
export const API_SEVERITIES = ["critical", "high", "medium", "low", "informational"] as const;
export type ApiSeverity = (typeof API_SEVERITIES)[number];

export interface ApiFinding {
  id: string;
  account: { id: string; ref: string };
  checkId: string;
  controlId: string | null;
  severity: string;
  status: ApiFindingStatus;
  lastAssessment: string;
  notAssessedReason: string | null;
  resource: { id: string; label: string; type: string; region: string };
  title: string;
  reason: string;
  remediation: unknown;
  frameworks: unknown;
  engine: string;
  firstSeenAt: string;
  lastSeenAt: string;
  fixedAt: string | null;
  lastScanId: string | null;
  evidenceId: string | null;
  exception: { id: string; expiresAt: string } | null;
  /** Always set by the fetchers; null when nothing is assigned. */
  ownership?: FindingOwnership | null;
  /** Who is responsible: assigned by hand, else by an ownership rule. Null when nobody is. */
  assigned?: AssignedOwner | null;
  /** Always set by the fetchers; null when the finding has no deadline. */
  sla?: FindingSla | null;
}

export interface FindingCounts {
  open: number;
  fixed: number;
  not_assessed: number;
  excepted: number;
}

export interface FindingsPage {
  findings: ApiFinding[];
  nextCursor: string | null;
  counts: FindingCounts;
  basis: { source: string; asOf: string | null }; // asOf is null until a scan has finished
}

// ── query whitelist ────────────────────────────────────────────────────────

const TOKEN = /^[A-Za-z0-9._:-]{1,128}$/;
const ENGINE = /^[A-Za-z0-9._-]{1,64}$/;
const CURSOR = /^[A-Za-z0-9_\-=.~+/]{1,1024}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isFindingId(id: string): boolean {
  return UUID.test(id);
}

export type QueryResult = { ok: true; query: string } | { ok: false; message: string };

/**
 * Keeps only the contract's query parameters, validated; every other parameter is dropped. An invalid value
 * for a known parameter is refused (the Go API answers 400 for the same), never silently rewritten.
 */
export function buildFindingsQuery(input: URLSearchParams): QueryResult {
  const out = new URLSearchParams();
  const bad = (name: string): QueryResult => ({ ok: false, message: `invalid ${name}` });

  const status = input.get("status");
  if (status !== null) {
    const s = status.toLowerCase();
    if (!(API_FINDING_STATUSES as readonly string[]).includes(s)) return bad("status");
    out.set("status", s);
  }
  for (const sev of input.getAll("severity")) {
    const s = sev.toLowerCase();
    if (!(API_SEVERITIES as readonly string[]).includes(s)) return bad("severity");
    out.append("severity", s);
  }
  const engine = input.get("engine");
  if (engine !== null) {
    if (!ENGINE.test(engine)) return bad("engine");
    out.set("engine", engine);
  }
  for (const k of ["cloud_account_id", "control_id", "check_id"] as const) {
    const v = input.get(k);
    if (v === null) continue;
    if (!TOKEN.test(v)) return bad(k);
    out.set(k, v);
  }
  const q = input.get("q");
  if (q !== null) {
    const t = q.trim();
    if (t.length > 100 || /[\x00-\x1f\x7f]/.test(t)) return bad("q");
    if (t !== "") out.set("q", t);
  }
  const owner = input.get("owner");
  if (owner !== null) {
    if (owner.length > 200 || /[\x00-\x1f\x7f]/.test(owner)) return bad("owner");
    if (owner !== "") out.set("owner", owner);
  }
  const overdue = input.get("overdue");
  if (overdue !== null) {
    if (overdue !== "true") return bad("overdue");
    out.set("overdue", overdue);
  }
  const cursor = input.get("cursor");
  if (cursor !== null) {
    if (!CURSOR.test(cursor)) return bad("cursor");
    out.set("cursor", cursor);
  }
  const limit = input.get("limit");
  if (limit !== null) {
    if (!/^\d{1,3}$/.test(limit)) return bad("limit");
    const n = Number(limit);
    if (n < 1 || n > 200) return bad("limit");
    out.set("limit", String(n));
  }
  return { ok: true, query: out.toString() };
}

export type Plan = { ok: true; path: string } | { ok: false; status: number; message: string };

/** What the BFF may send upstream for GET /api/findings. */
export function planFindingsRequest(url: string): Plan {
  const q = buildFindingsQuery(new URL(url).searchParams);
  if (!q.ok) return { ok: false, status: 400, message: q.message };
  return { ok: true, path: `/api/findings${q.query ? "?" + q.query : ""}` };
}

/** What the BFF may send upstream for GET /api/findings/{id}: only a well-formed id. */
export function planFindingRequest(id: string): Plan {
  return isFindingId(id) ? { ok: true, path: `/api/findings/${id}` } : { ok: false, status: 404, message: "finding not found" };
}

// ── response validation ────────────────────────────────────────────────────

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const strOrNull = (v: unknown) => v === null || v === undefined || isStr(v);

/** A reason string when the body is not a complete finding, else null. */
export function validateFinding(b: unknown): string | null {
  if (!isObj(b)) return "finding is not an object";
  if (!isStr(b.id) || b.id === "") return "finding without id";
  if (!isObj(b.account) || !isStr(b.account.ref)) return "finding without account ref";
  if (!isStr(b.checkId) || b.checkId === "") return "finding without check id";
  if (!isStr(b.severity)) return "finding without severity";
  if (!isStr(b.status) || !(API_FINDING_STATUSES as readonly string[]).includes(b.status)) return "finding with unknown status";
  if (!isStr(b.lastAssessment)) return "finding without last assessment";
  if (!isObj(b.resource) || !isStr(b.resource.id)) return "finding without resource";
  if (!isStr(b.firstSeenAt) || !isStr(b.lastSeenAt)) return "finding without timestamps";
  if (![b.controlId, b.notAssessedReason, b.fixedAt, b.lastScanId, b.evidenceId].every(strOrNull)) return "finding with malformed optional field";
  if (b.status === "excepted" && !(isObj(b.exception) && isStr(b.exception.expiresAt))) return "excepted finding without exception expiry";
  if (b.exception !== null && b.exception !== undefined && !(isObj(b.exception) && isStr(b.exception.expiresAt))) return "malformed exception";
  const ownership = b.ownership !== null && b.ownership !== undefined ? validateOwnership(b.ownership) : null;
  if (ownership) return ownership;
  if (b.assigned !== null && b.assigned !== undefined && !validateAssigned(b.assigned)) return "finding with a malformed owner";
  return b.sla !== null && b.sla !== undefined ? validateSla(b.sla) : null;
}

export function validateFindingsPage(b: unknown): string | null {
  if (!isObj(b)) return "not an object";
  if (!Array.isArray(b.findings)) return "missing findings array";
  for (const f of b.findings) {
    const p = validateFinding(f);
    if (p) return p;
  }
  if (!(b.nextCursor === null || b.nextCursor === undefined || isStr(b.nextCursor))) return "malformed nextCursor";
  if (!isObj(b.basis) || !strOrNull(b.basis.asOf)) return "missing basis";
  if (!isObj(b.counts)) return "missing counts";
  for (const k of API_FINDING_STATUSES) {
    const n = b.counts[k];
    if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return "malformed counts";
  }
  return null;
}

/** Fills the optional fields so the screens read one shape. Call only after validation. */
function normalise(f: ApiFinding): ApiFinding {
  return {
    ...f,
    controlId: f.controlId ?? null,
    notAssessedReason: f.notAssessedReason ?? null,
    fixedAt: f.fixedAt ?? null,
    lastScanId: f.lastScanId ?? null,
    evidenceId: f.evidenceId ?? null,
    exception: f.exception ?? null,
    ownership: f.ownership ?? null,
    assigned: f.assigned ?? null,
    sla: f.sla ?? null,
    resource: { id: f.resource.id, label: f.resource.label ?? "", type: f.resource.type ?? "", region: f.resource.region ?? "" },
  };
}

// ── display mapping (pure) ─────────────────────────────────────────────────

export type FindingTone = "danger" | "success" | "warning" | "neutral";
export interface FindingDisplay {
  label: string;
  tone: FindingTone;
  /** The line shown under the status; always present when the state needs an explanation. */
  note: string | null;
  /** True when the finding must not be read as passing. */
  notPassing: boolean;
}

/**
 * How a finding's state is shown. Not assessed (by status, or by a last assessment other than FAIL on a
 * non-fixed finding) is never rendered as passing; it says why it could not be checked.
 */
export function describeFindingState(f: Pick<ApiFinding, "status" | "lastAssessment" | "notAssessedReason" | "exception" | "fixedAt">): FindingDisplay {
  const notAssessed = (): FindingDisplay => ({
    label: "Not assessed",
    tone: "warning",
    note: `Not assessed: ${f.notAssessedReason?.trim() || "no reason recorded"}`,
    notPassing: true,
  });
  switch (f.status) {
    case "not_assessed":
      return notAssessed();
    case "excepted":
      return {
        label: "Excepted",
        tone: "neutral",
        note: f.exception ? `Exception expires ${f.exception.expiresAt}` : "Exception expiry not recorded",
        notPassing: true,
      };
    case "fixed":
      return { label: "Fixed", tone: "success", note: f.fixedAt ? `Fixed ${f.fixedAt}` : null, notPassing: false };
    default:
      // open: a known failure stays open even when the latest check could not run.
      if (f.lastAssessment.toUpperCase() !== "FAIL") {
        const d = notAssessed();
        return { ...d, label: "Open", tone: "danger", note: `${d.note}. Last known result: failing.` };
      }
      return { label: "Open", tone: "danger", note: null, notPassing: true };
  }
}

/** Honest title/description for an empty findings list: never imply a clean result when unscanned or not assessed. */
export function describeEmptyFindingsState(input: {
  status: ApiFindingStatus;
  isFiltered: boolean;
  counts: FindingCounts | null;
  asOf: string | null;
}): { title: string; description: string } {
  const statusLabel: Record<ApiFindingStatus, string> = {
    open: "open",
    fixed: "fixed",
    not_assessed: "not assessed",
    excepted: "excepted",
  };
  if (input.isFiltered) {
    return {
      title: "No findings match these filters",
      description: "The API answered and returned none for this filter selection.",
    };
  }
  if (!input.asOf) {
    return {
      title: `No ${statusLabel[input.status]} findings yet`,
      description: "No scan has completed yet, so nothing has been assessed. This is not a clean result — run a scan first.",
    };
  }
  if (input.status === "open" && input.counts && input.counts.not_assessed > 0) {
    const n = input.counts.not_assessed;
    return {
      title: "No open findings",
      description: `No assessed resource is failing right now, but ${n} ${n === 1 ? "finding is" : "findings are"} not assessed, so this is not a clean result.`,
    };
  }
  return {
    title: `No ${statusLabel[input.status]} findings`,
    description: "The API answered and returned none. Run a scan if an account has not been assessed yet.",
  };
}

/** Lines of remediation guidance from whatever shape the check catalogue stored (string, list, or object). */
export function remediationLines(r: unknown): string[] {
  const out: string[] = [];
  const walk = (v: unknown, depth: number) => {
    if (depth > 3 || v === null || v === undefined) return;
    if (isStr(v)) {
      if (v.trim()) out.push(v.trim());
    } else if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
    } else if (isObj(v)) {
      for (const k of ["text", "description", "recommendation", "instruction", "steps", "code", "url"]) walk(v[k], depth + 1);
    }
  };
  walk(r, 0);
  return out;
}

/** Framework labels from a list of strings/objects or an object keyed by framework. */
export function frameworkLabels(v: unknown): string[] {
  if (Array.isArray(v)) {
    return v
      .map((x) => (isStr(x) ? x : isObj(x) ? [x.framework ?? x.name, x.id ?? x.control ?? x.version].filter(isStr).join(" ") : ""))
      .filter((s) => s !== "");
  }
  if (isObj(v)) {
    return Object.entries(v).map(([k, val]) => {
      const rest = Array.isArray(val) ? val.filter(isStr).join(", ") : isStr(val) ? val : "";
      return rest ? `${k}: ${rest}` : k;
    });
  }
  return [];
}

// ── fetchers ───────────────────────────────────────────────────────────────

export interface FindingsQuery {
  status?: ApiFindingStatus;
  severity?: string[];
  cloud_account_id?: string;
  control_id?: string;
  check_id?: string;
  q?: string;
  /** "me", "none" or a user id. */
  owner?: string;
  overdue?: boolean;
  cursor?: string;
  limit?: number;
}

export function findingsQueryString(q: FindingsQuery): string {
  const p = new URLSearchParams();
  if (q.status) p.set("status", q.status);
  for (const s of q.severity ?? []) p.append("severity", s);
  if (q.cloud_account_id) p.set("cloud_account_id", q.cloud_account_id);
  if (q.control_id) p.set("control_id", q.control_id);
  if (q.check_id) p.set("check_id", q.check_id);
  if (q.q) p.set("q", q.q);
  if (q.owner) p.set("owner", q.owner);
  if (q.overdue) p.set("overdue", "true");
  if (q.cursor) p.set("cursor", q.cursor);
  if (q.limit) p.set("limit", String(q.limit));
  return p.toString();
}

/** One request: a page of findings with counts. A malformed body is an error, never an empty list. */
export async function fetchFindingsPage(q: FindingsQuery = {}): Promise<FindingsPage> {
  const qs = findingsQueryString(q);
  const body = await apiGet<unknown>(`/api/findings${qs ? "?" + qs : ""}`, "findings");
  const problem = validateFindingsPage(body);
  if (problem) throw new ApiError(502, `findings: incomplete answer (${problem})`);
  const b = body as FindingsPage;
  return {
    findings: b.findings.map(normalise),
    nextCursor: b.nextCursor ?? null,
    counts: b.counts,
    basis: b.basis,
  };
}

/** One finding by id; null only when the API says it does not exist for this tenant. */
export async function fetchFindingDetail(id: string): Promise<ApiFinding | null> {
  let body: unknown;
  try {
    body = await apiGet<unknown>(`/api/findings/${encodeURIComponent(id)}`, "finding");
  } catch (e) {
    if (e instanceof NotImplementedError) return null; // 404: unknown, malformed or another tenant's id
    throw e;
  }
  const problem = validateFinding(body);
  if (problem) throw new ApiError(502, `finding: incomplete answer (${problem})`);
  return normalise(body as ApiFinding);
}

/** Replaces a finding's ownership and returns the finding as the API now has it. */
export async function saveOwnership(id: string, update: OwnershipUpdate): Promise<ApiFinding> {
  const body = await apiSend<unknown>("PUT", `/api/findings/${encodeURIComponent(id)}/ownership`, "change the owner", update);
  const problem = validateFinding(body);
  if (problem) throw new ApiError(502, `finding: incomplete answer (${problem})`);
  return normalise(body as ApiFinding);
}
