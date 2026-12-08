/**
 * lib/company-os-export: product side of the Company OS lead-pull contract (lead-pull v1, frozen 2026-11-16).
 * Contract: tricognita-company-os/docs/launch/INTEGRATION_CONTRACT.md (owned by the Company OS session). This file
 * implements it and must not redefine it; a difference is written to PRODUCT_HANDOFF.md, not fixed here.
 *
 * Pure functions (no I/O) so the signatures and the paging rules are unit-testable against the contract's test vectors.
 * Server-side only. The two secrets must never reach browser code or a NEXT_PUBLIC_ variable.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { LeadEntry, LeadKind } from "./leads";

export const PULL_PATH = "/api/integrations/company-os/leads";
export const PULL_SCHEMA = "tricognita.lead-pull.v1";
export const ENVELOPE_SCHEMA = "tricognita.lead.v1";
export const MAX_SKEW_SECONDS = 300;
export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 50;
const MIN_SECRET_BYTES = 32;

type EnvelopeKind = "demo" | "contact" | "pilot" | "scoping_call" | "other";
const KIND_MAP: Record<LeadKind, EnvelopeKind> = {
  scoping_call: "scoping_call",
  request_demo: "demo",
  pilot_application: "pilot",
  contact: "contact",
  waitlist: "other",
};

export function secretUsable(s: string | undefined): s is string {
  return typeof s === "string" && Buffer.byteLength(s) >= MIN_SECRET_BYTES;
}

const hmacHex = (key: string, msg: string) => createHmac("sha256", Buffer.from(key, "utf8")).update(msg).digest("hex");

function safeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** The exact message the pull request is signed over (contract section 3). */
export function pullAuthMessage(after: string, limit: string, t: number | string): string {
  return `GET\n${PULL_PATH}\n${after}\n${limit}\n${t}`;
}

/** Header value Company OS sends. Exported so tests (and only tests) can play the client. */
export function signPull(secret: string, after: string, limit: string, t: number): string {
  return `t=${t},v1=${hmacHex(secret, pullAuthMessage(after, limit, t))}`;
}

/**
 * Verify X-CompanyOS-Auth. `after` and `limit` are the DECODED values exactly as sent ("" when absent).
 * Accepts the current and the previous secret. Every failure is the same `false`: no detail leaves this function.
 */
export function verifyPull(
  header: string | null,
  after: string,
  limit: string,
  secrets: Array<string | undefined>,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  if (!header || header.length > 200) return false;
  const m = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(header);
  if (!m) return false;
  const t = Number(m[1]);
  if (!Number.isSafeInteger(t) || Math.abs(nowSeconds - t) > MAX_SKEW_SECONDS) return false;
  let ok = false; // evaluate every usable secret: no early exit that depends on which one matched
  for (const s of secrets) {
    if (!secretUsable(s)) continue;
    if (safeEqualHex(hmacHex(s, pullAuthMessage(after, limit, m[1])), m[2])) ok = true;
  }
  return ok;
}

/** `t=<unix>,v1=<hex HMAC-SHA256 of "<t>." + envelope>`, signed with the intake secret at response time. */
export function signEnvelope(intakeSecret: string, envelope: string, t: number): string {
  if (!secretUsable(intakeSecret)) throw new Error("intake secret must be at least 32 bytes");
  return `t=${t},v1=${hmacHex(intakeSecret, `${t}.${envelope}`)}`;
}

// ── Envelope ────────────────────────────────────────────────────────────────

const CTRL_ALL = /[\x00-\x1f\x7f]/g;
const CTRL_EXCEPT_NL = /[\x00-\x09\x0b-\x1f\x7f]/g;

const oneLine = (v: string | undefined, max: number) => (v ? v.replace(CTRL_ALL, " ").trim().slice(0, max) : "");

/** The path of the page the form was on. The stored value is a full referer URL; only the path crosses. */
export function sourcePage(sourcePath: string | undefined): string {
  if (!sourcePath) return "";
  try {
    const p = sourcePath.startsWith("/") ? sourcePath.split(/[?#]/)[0] : new URL(sourcePath).pathname;
    return oneLine(p, 300);
  } catch {
    return "";
  }
}

/**
 * The exact JSON text of one `tricognita.lead.v1` envelope. Key order is fixed and the string is what gets signed
 * and sent, so the receiver verifies the same bytes. Only the contract's fields are emitted: never IP, user agent,
 * status or founder notes.
 *
 * `request_id` is the lead's own id: the product does not keep a separate trace id per submission, and the lead id is
 * the one identifier that ties the enquiry to its log lines. `received_at` is the stored submission time (ISO UTC).
 */
export function buildEnvelope(lead: LeadEntry): string {
  const env: Record<string, string> = {
    schema: ENVELOPE_SCHEMA,
    lead_id: lead.id,
    request_id: lead.id,
    received_at: lead.submitted_at,
    kind: KIND_MAP[lead.kind] ?? "other",
    name: oneLine(lead.name, 120),
    email: oneLine(lead.email, 254),
  };
  const company = oneLine(lead.company, 200);
  if (company) env.company = company;
  const message = lead.use_case ? lead.use_case.replace(CTRL_EXCEPT_NL, " ").slice(0, 2000) : "";
  if (message.trim()) env.message = message;
  const page = sourcePage(lead.source_path);
  if (page) env.source_page = page;
  return JSON.stringify(env);
}

// ── Cursor and paging ───────────────────────────────────────────────────────

const CURSOR_RE = /^\d{4}-\d{2}-\d{2}T[0-9:.]{8,14}Z\|[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;

/** Opaque to Company OS. Sorts exactly like (submitted_at, id), which is the export order. */
export const cursorOf = (lead: Pick<LeadEntry, "submitted_at" | "id">) => `${lead.submitted_at}|${lead.id}`;

export const validCursor = (after: string) => after === "" || CURSOR_RE.test(after);

/** Returns the limit (1..50), or null when the raw string is present but not an integer in range. */
export function parseLimit(raw: string | null): number | null {
  if (raw === null || raw === "") return DEFAULT_LIMIT;
  if (!/^\d{1,3}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 && n <= MAX_LIMIT ? n : null;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export interface PageResult {
  leads: LeadEntry[];
  nextCursor: string;
  more: boolean;
  truncated: boolean;
}

/**
 * Oldest first, strictly after `after`. Same input, same output: Company OS retries with the same cursor after any
 * failure and must get the same leads. `truncated` means the cursor is older than the oldest enquiry still held, so
 * enquiries may have been trimmed from the inbox between pulls; the leads that remain are still returned.
 */
export function pageLeads(all: LeadEntry[], after: string, limit: number): PageResult {
  const sorted = all.map((l) => ({ l, c: cursorOf(l) })).sort((x, y) => cmp(x.c, y.c));
  const truncated = after !== "" && sorted.length > 0 && cmp(after, sorted[0].c) < 0;
  const rest = after === "" ? sorted : sorted.filter((x) => cmp(x.c, after) > 0);
  const page = rest.slice(0, limit);
  return {
    leads: page.map((x) => x.l),
    nextCursor: page.length ? page[page.length - 1].c : after,
    more: rest.length > page.length,
    truncated,
  };
}
