/**
 * lib/lead-guard — pure validation + abuse-guard helpers for the PUBLIC lead routes (/api/contact, /api/leads).
 * No I/O here so the rules are unit-testable (lead-guard.test.ts). Rate limiting itself lives in lib/rate-limit.
 */

export const HONEYPOT_FIELD = "hp_url";
const MAX_NAME = 120;
const MAX_FIELD = 200;
const MAX_MESSAGE = 2000;
const EMAIL_RE = /^[^\s@<>"',;]{1,64}@[^\s@<>"',;]{1,190}\.[A-Za-z]{2,24}$/;
const CTRL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/;

export interface ContactInput { name: string; email: string; company: string; message: string }
export type ContactValidation = { ok: true; value: ContactInput } | { ok: false; error: string };

function clean(v: unknown, max: number, multiline = false): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (!t || t.length > max || CTRL_RE.test(t)) return null;
  if (!multiline && /[\r\n]/.test(t)) return null;
  return t;
}

/** Strict validation: wrong type / too long / control characters are rejected, never silently truncated. */
export function validateContact(body: unknown): ContactValidation {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "invalid_body" };
  const b = body as Record<string, unknown>;
  const name = clean(b.name, MAX_NAME);
  const email = clean(b.email, 254)?.toLowerCase() ?? null;
  const company = clean(b.company, MAX_FIELD);
  const message = clean(b.message, MAX_MESSAGE, true);
  if (!name) return { ok: false, error: "invalid_name" };
  if (!email || !EMAIL_RE.test(email)) return { ok: false, error: "invalid_email" };
  if (!company) return { ok: false, error: "invalid_company" };
  if (!message) return { ok: false, error: "invalid_message" };
  return { ok: true, value: { name, email, company, message } };
}

/** A hidden field real visitors never fill. Bots that populate every input trip it. */
export function honeypotTripped(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  const v = (body as Record<string, unknown>)[HONEYPOT_FIELD];
  return typeof v === "string" && v.trim().length > 0;
}

export function leadRateKey(scope: string, ip: string): string {
  return `lead:${scope}:${ip || "unknown"}`;
}
