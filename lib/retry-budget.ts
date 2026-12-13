/**
 * lib/retry-budget.ts: a bounded retry for one upstream call (RC-3 P0-5). Edge-safe, no dependencies.
 *
 * A cold Fly machine takes about 9 seconds to boot, longer than a single 8 second deadline, so one attempt turned every
 * first request after an idle period into a 503. The call is now retried inside a total budget; each attempt gets the
 * smaller of the per-attempt limit and what remains of the budget, so the worst case is the budget, never more.
 */
export interface RetryOptions {
  budgetMs: number;
  perAttemptMs: number;
  maxAttempts: number;
  delayMs: number;
  isRetryable: (err: unknown) => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export async function retryWithinBudget<T>(attempt: (timeoutMs: number) => Promise<T>, o: RetryOptions): Promise<T> {
  const now = o.now ?? Date.now;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const start = now();
  let last: unknown;
  for (let n = 1; n <= o.maxAttempts; n++) {
    const remaining = o.budgetMs - (now() - start);
    if (remaining <= 0) break;
    try {
      return await attempt(Math.min(o.perAttemptMs, remaining));
    } catch (err) {
      last = err;
      if (!o.isRetryable(err) || n === o.maxAttempts) break;
      const left = o.budgetMs - (now() - start);
      if (left <= o.delayMs) break;
      await sleep(o.delayMs);
    }
  }
  throw last ?? new Error("retry budget exhausted");
}
