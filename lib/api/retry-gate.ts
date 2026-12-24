/**
 * RL-2: client-side recovery from the API's per-tenant rate limit (HTTP 429).
 *
 * Path: browser -> BFF (/api/*, re-mints the JIT token per request) -> Go API. The retry lives HERE, in the browser,
 * so every retry is a fresh request through the BFF (fresh session check, fresh token) and no serverless time is held.
 *
 * Policy
 *  - Only GET/HEAD. Retried statuses: 429, and 503 only when it carries Retry-After (the BFF's session_check_unavailable),
 *    at most once. 401/403/404/other 4xx and 500/502/504 are never retried.
 *  - Wait = Retry-After (seconds or HTTP-date), capped at 10 s; without it, exponential backoff with full jitter
 *    (random in [0, min(10 s, 500 ms * 2^attempt))). At most 3 retries and about 15 s in total, then the last response is
 *    returned and the caller shows its recoverable error ("Try again").
 *  - One gate per tab: a retry window ("not before") set by any 429 is waited out by every other request, so N
 *    concurrent callers produce one retry wave after the window, not N x M requests.
 *  - reset() (logout, session expiry) bumps an epoch: waiting callers reject with RetryAbortedError, and a response that
 *    lands after the reset is discarded. The gate is module state in the browser: per tab, never shared across tabs,
 *    users or sessions; it caches nothing (no response bodies are kept).
 */

export const MAX_RETRIES = 3;
export const MAX_WAIT_MS = 10_000;
export const TOTAL_BUDGET_MS = 15_000;
const BACKOFF_BASE_MS = 500;
/** Floor for a hinted wait: "Retry-After: 0" (or a date already past) still waits this long plus jitter. */
const MIN_HINT_MS = 250;

/** The retry was cancelled because the session ended (logout, expiry). Named AbortError so callers treat it as a cancel. */
export class RetryAbortedError extends Error {
  constructor() {
    super("request cancelled: the session ended");
    this.name = "AbortError";
  }
}

function callerAbort(signal: AbortSignal): Error {
  const reason = (signal as { reason?: unknown }).reason;
  if (reason instanceof Error && reason.name === "AbortError") return reason;
  const e = new Error("request aborted");
  e.name = "AbortError";
  return e;
}

/** Retry-After as milliseconds (seconds or HTTP-date), capped at MAX_WAIT_MS; undefined when absent or unreadable. */
export function parseRetryAfterMs(value: string | null | undefined, nowMs: number): number | undefined {
  if (value == null) return undefined;
  const v = value.trim();
  if (v === "") return undefined;
  let ms: number;
  if (/^\d+(\.\d+)?$/.test(v)) ms = Number(v) * 1000;
  else {
    if (!/[A-Za-z]/.test(v)) return undefined; // "-1" and friends are not dates
    const at = Date.parse(v);
    if (Number.isNaN(at)) return undefined;
    ms = Math.max(0, at - nowMs);
  }
  return Math.min(Math.round(ms), MAX_WAIT_MS);
}

export interface GateOptions {
  /** Jitter source in [0,1). Tests only. */
  random?: () => number;
}

export interface GateFetchOptions {
  signal?: AbortSignal | null;
}

export interface RetryGate {
  fetch(doFetch: () => Promise<Response>, method: string, opts?: GateFetchOptions): Promise<Response>;
  /** Cancel every waiting retry, forget the shared window. Call on logout and session expiry. */
  reset(): void;
  /** Epoch ms before which no gated request is sent (0 when none). */
  notBefore(): number;
}

export function createRetryGate(options: GateOptions = {}): RetryGate {
  const random = options.random ?? Math.random;
  let epoch = 0;
  let notBefore = 0;
  const sleepers = new Set<() => void>();

  function sleep(ms: number, signal: AbortSignal | null | undefined, myEpoch: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const cancel = () => { cleanup(); reject(epoch !== myEpoch ? new RetryAbortedError() : callerAbort(signal as AbortSignal)); };
      const cleanup = () => {
        clearTimeout(timer);
        sleepers.delete(cancel);
        signal?.removeEventListener("abort", cancel);
      };
      sleepers.add(cancel);
      signal?.addEventListener("abort", cancel);
      const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
    });
  }

  function check(signal: AbortSignal | null | undefined, myEpoch: number) {
    if (epoch !== myEpoch) throw new RetryAbortedError();
    if (signal?.aborted) throw callerAbort(signal);
  }

  async function run(doFetch: () => Promise<Response>, method: string, opts: GateFetchOptions = {}): Promise<Response> {
    const signal = opts.signal;
    const myEpoch = epoch;
    const started = Date.now();
    const idempotent = method === "GET" || method === "HEAD";
    let retries = 0;
    let retried503 = false;
    for (;;) {
      check(signal, myEpoch);
      // Wait out the shared window (set by any request that got a 429), re-reading it after each sleep.
      for (let wait = notBefore - Date.now(); wait > 0; wait = notBefore - Date.now()) {
        await sleep(wait, signal, myEpoch);
        check(signal, myEpoch);
      }
      const res = await doFetch();
      // Logout or expiry while this was in flight: hand nothing back.
      check(signal, myEpoch);
      if (!idempotent || retries >= MAX_RETRIES) return res;
      const retryAfter = res.headers?.get?.("Retry-After");
      const hinted = parseRetryAfterMs(retryAfter, Date.now());
      let retryable = res.status === 429;
      if (res.status === 503 && retryAfter != null && hinted !== undefined && !retried503) {
        retryable = true;
        retried503 = true;
      }
      if (!retryable) return res;
      const delay = hinted !== undefined ? Math.max(hinted, MIN_HINT_MS + Math.floor(random() * MIN_HINT_MS)) : Math.floor(random() * Math.min(MAX_WAIT_MS, BACKOFF_BASE_MS * 2 ** retries));
      if (Date.now() - started + delay > TOTAL_BUDGET_MS) return res;
      // This reply is not used. Cancel it: an unread one keeps its request open and uses up the browser's connections.
      void res.body?.cancel().catch(() => {});
      retries++;
      notBefore = Math.max(notBefore, Date.now() + delay);
    }
  }

  return {
    fetch: run,
    reset() {
      epoch++;
      notBefore = 0;
      for (const cancel of [...sleepers]) cancel();
    },
    notBefore: () => notBefore,
  };
}

const tabGate = createRetryGate();

/** Drop-in for fetch() on dashboard reads: same arguments, same Response (headers intact), 429 recovery for GET/HEAD. */
export function gatedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const method = (init?.method ?? "GET").toUpperCase();
  // Writes bypass the gate entirely: they are never retried and never wait on a read's 429 window.
  if (method !== "GET" && method !== "HEAD") return fetch(input, init);
  return tabGate.fetch(() => fetch(input, init), method, { signal: init?.signal });
}

/** Logout / session expiry: cancel pending retries and forget the rate-limit window for this tab. */
export function resetRetryGate(): void {
  tabGate.reset();
}
