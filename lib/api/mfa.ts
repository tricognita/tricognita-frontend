/**
 * Browser client for /api/auth/mfa. Maps every HTTP outcome to a named result
 * so the screen never has to guess: a failure is shown as a failure, an invalid
 * code as an invalid code, and the secret never leaves the setup step.
 */

export type MfaFailure =
  | "invalid_code" | "already_enabled" | "unavailable" | "not_configured" | "unauthenticated" | "rate_limited" | "error";
export type MfaResult<T> = { ok: true; value: T } | { ok: false; reason: MfaFailure };

export interface MfaSetup {
  /** Base32 secret, for manual entry. Shown once during setup. */
  secret: string;
  /** otpauth:// URI, rendered as a QR code. */
  uri: string;
}

type FetchLike = typeof fetch;

async function errorCode(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    return body.error ?? "";
  } catch {
    return "";
  }
}

async function failure(res: Response): Promise<{ ok: false; reason: MfaFailure }> {
  if (res.status === 401) return { ok: false, reason: "unauthenticated" };
  if (res.status === 429) return { ok: false, reason: "rate_limited" };
  const code = await errorCode(res);
  if (res.status >= 500) return { ok: false, reason: code === "mfa_unavailable" ? "not_configured" : "unavailable" };
  if (code === "invalid_code") return { ok: false, reason: "invalid_code" };
  if (code === "mfa_already_enabled") return { ok: false, reason: "already_enabled" };
  return { ok: false, reason: "error" };
}

export async function beginMfa(f: FetchLike = fetch): Promise<MfaResult<MfaSetup>> {
  let res: Response;
  try {
    res = await f("/api/auth/mfa", { credentials: "same-origin", headers: { Accept: "application/json" } });
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  if (!res.ok) return failure(res);
  const body = (await res.json()) as Partial<MfaSetup>;
  if (typeof body.secret !== "string" || typeof body.uri !== "string") return { ok: false, reason: "error" };
  return { ok: true, value: { secret: body.secret, uri: body.uri } };
}

/** `reauth` is present (true) only when the server ended an enrolment-only session: sign in again with a code. */
export type MfaPostResult = { ok: true; value: true; reauth?: true } | { ok: false; reason: MfaFailure };

async function post(action: "enable" | "disable", code: string, f: FetchLike): Promise<MfaPostResult> {
  let res: Response;
  try {
    res = await f("/api/auth/mfa", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, code }),
    });
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  if (!res.ok) return failure(res);
  const body = (await res.json().catch(() => ({}))) as { reauth?: boolean };
  return body.reauth === true ? { ok: true, value: true, reauth: true } : { ok: true, value: true };
}

/** Remaining unused recovery codes (a count only). */
export async function recoveryStatus(f: FetchLike = fetch): Promise<MfaResult<number>> {
  let res: Response;
  try {
    res = await f("/api/auth/mfa/recovery", { credentials: "same-origin", headers: { Accept: "application/json" }, cache: "no-store" });
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  if (!res.ok) return failure(res);
  const body = (await res.json().catch(() => ({}))) as { remaining?: unknown };
  return typeof body.remaining === "number" ? { ok: true, value: body.remaining } : { ok: false, reason: "error" };
}

/**
 * Generate a fresh set. The codes exist only in this response: hold them in component state, never in storage. The
 * server ends the current session (every other session is voided), so the caller must send the user to sign in again.
 */
export async function generateRecoveryCodes(code: string, f: FetchLike = fetch): Promise<MfaResult<string[]>> {
  let res: Response;
  try {
    res = await f("/api/auth/mfa/recovery", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  if (!res.ok) return failure(res);
  const body = (await res.json().catch(() => ({}))) as { codes?: unknown };
  if (!Array.isArray(body.codes) || body.codes.length === 0 || !body.codes.every((c) => typeof c === "string")) return { ok: false, reason: "error" };
  return { ok: true, value: body.codes as string[] };
}

export const confirmMfa = (code: string, f: FetchLike = fetch) => post("enable", code, f);
export const disableMfa = (code: string, f: FetchLike = fetch) => post("disable", code, f);

/** A TOTP code is exactly six digits; anything else is not sent. */
export function isWellFormedCode(code: string): boolean {
  return /^\d{6}$/.test(code);
}
