/**
 * The one place the product talks to the BFF.
 *
 * Browser → Next BFF (`/api/*`) → Go API. The browser never holds a JIT token
 * and never names a tenant: the BFF mints the token from the session cookie and
 * the backend resolves the tenant from it.
 *
 * The important behaviour here is how failures are classified, because the
 * product renders three different things and they must not be confused:
 *
 *   NotImplementedError → "Not available yet"  — the capability is not built
 *   Error               → "We could not load this" — it is built and it broke
 *   empty array         → "Nothing to show"    — it worked and there is nothing
 *
 * A backend that is unreachable is an ERROR, never an empty result. Reporting
 * an outage as "no findings" is the failure this whole layer exists to avoid.
 */

import { NotImplementedError } from "@/lib/data/types";
import { gatedFetch } from "./retry-gate";

export class ApiError extends Error {
  readonly status: number;
  /** The machine-readable `error` the API gave for a refusal (e.g. provider_not_enabled_in_beta), when it gave one. */
  readonly code?: string;
  /** Seconds the API asked us to wait (Retry-After) on a 429, when it said. */
  retryAfterSeconds?: number;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

/** A cancel (unmount, logout, session expiry), not a failure: screens show no error for it. */
export function isAbortError(e: unknown): boolean {
  return e instanceof Error && e.name === "AbortError";
}

/** True for an authorisation refusal (401/403). Everything else (5xx, unreachable) is an outage, shown differently. */
export function isDeniedError(e: unknown): boolean {
  return e instanceof ApiError && (e.status === 401 || e.status === 403);
}

export async function apiGet<T>(path: string, capability: string, opts: { signal?: AbortSignal } = {}): Promise<T> {
  let res: Response;
  try {
    // gatedFetch: a 429 is retried within a bounded, shared window (lib/api/retry-gate.ts).
    res = await gatedFetch(path, {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
      signal: opts.signal,
    });
  } catch (cause) {
    // A cancel (unmount, logout) is not an outage: let it through unchanged.
    if (isAbortError(cause)) throw cause;
    throw new ApiError(0, `${capability} could not be reached: ${String(cause)}`);
  }

  // 404 and 501 mean the capability is not served yet. Everything else that
  // failed is a failure, and the reader is told so rather than shown a blank.
  if (res.status === 404 || res.status === 501) {
    throw new NotImplementedError(capability);
  }
  if (res.status === 401 || res.status === 403) {
    let code: string | undefined;
    try {
      const body = (await res.json()) as { error?: unknown };
      if (typeof body.error === "string") code = body.error;
    } catch {
      // No readable body: the refusal stands without a code.
    }
    throw new ApiError(res.status, `not authorised to read ${capability}`, code);
  }
  if (!res.ok) {
    let detail = `${res.status}`;
    try {
      const body = (await res.json()) as { error?: string; message?: string };
      detail = body.message ?? body.error ?? detail;
    } catch {
      // A non-JSON error body is still an error.
    }
    const err = new ApiError(res.status, `${capability} could not be loaded: ${detail}`);
    const ra = Number(res.headers?.get?.("Retry-After"));
    if (res.status === 429 && Number.isFinite(ra) && ra >= 0) err.retryAfterSeconds = ra;
    throw err;
  }

  return (await res.json()) as T;
}

/** What to do when a change needs a second factor the session does not have. */
export const mfaNeeded = (capability: string): string =>
  `To ${capability}, sign in with your authenticator code. Set it up under Account security if you have none, then sign in again.`;

/** The error for a refused change (401 or 403). */
async function refusal(res: Response, capability: string): Promise<ApiError> {
  const body = (await res.json().catch(() => null)) as { error?: unknown; message?: unknown } | null;
  const code = typeof body?.error === "string" ? body.error : undefined;
  // These say what to do instead, so the server's words are shown.
  if ((code === "tenant_suspended" || code === "plan_limit_reached") && typeof body?.message === "string") return new ApiError(res.status, body.message, code);
  return new ApiError(res.status, code === "mfa_required" ? mfaNeeded(capability) : `not authorised to ${capability}`, code);
}

/**
 * apiPost is apiGet for the operations that change something.
 *
 * It classifies failures the same way, with one deliberate difference: a
 * mutation never returns an empty success. A request that could not be sent is
 * an error the caller must surface, because the alternative — a button that
 * looks as though it worked while nothing was asked of the cloud — is the most
 * damaging thing this product could render. The customer would believe a change
 * had been made.
 */
export async function apiPost<T>(path: string, capability: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
  } catch (cause) {
    throw new ApiError(0, `${capability} could not be reached: ${String(cause)}`);
  }

  if (res.status === 404 || res.status === 501) {
    throw new NotImplementedError(capability);
  }
  if (res.status === 401 || res.status === 403) {
    throw await refusal(res, capability);
  }
  if (!res.ok) {
    let detail = `${res.status}`;
    try {
      const b = (await res.json()) as { error?: string; message?: string };
      detail = b.message ?? b.error ?? detail;
    } catch {
      // A non-JSON error body is still an error.
    }
    throw new ApiError(res.status, `${capability} failed: ${detail}`);
  }
  return (await res.json()) as T;
}

/** apiDelete: like apiPost, a failed deletion is an error, never a silent success. */
export async function apiDelete<T>(path: string, capability: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: "DELETE",
      credentials: "same-origin",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
  } catch (cause) {
    throw new ApiError(0, `${capability} could not be reached: ${String(cause)}`);
  }
  if (res.status === 401 || res.status === 403) throw await refusal(res, capability);
  if (!res.ok) {
    let detail = `${res.status}`;
    try {
      const b = (await res.json()) as { error?: string; message?: string };
      detail = b.message ?? b.error ?? detail;
    } catch {
      // A non-JSON error body is still an error.
    }
    throw new ApiError(res.status, `${capability} failed: ${detail}`);
  }
  return (await res.json()) as T;
}

/** apiSend: any mutation method; a failed request is an error, never a silent success. */
export async function apiSend<T>(
  method: "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  capability: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: { Accept: "application/json", "Content-Type": "application/json", ...extraHeaders },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (cause) {
    throw new ApiError(0, `${capability} could not be reached: ${String(cause)}`);
  }
  if (res.status === 401 || res.status === 403) {
    throw await refusal(res, capability);
  }
  if (!res.ok) {
    let detail = `${res.status}`;
    let code: string | undefined;
    try {
      const b = (await res.json()) as { error?: string; message?: string };
      detail = b.message ?? b.error ?? detail;
      code = b.error;
    } catch {
      // A non-JSON error body is still an error.
    }
    throw new ApiError(res.status, `${capability} failed: ${detail}`, code);
  }
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiError(res.status, `${capability}: the response could not be read, so the result is unknown`);
  }
}
