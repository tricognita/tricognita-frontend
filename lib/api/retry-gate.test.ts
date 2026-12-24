/**
 * RL-2: client-side 429 recovery. One shared gate per tab; GET/HEAD only; Retry-After honoured; bounded;
 * aborted by the caller's signal and by logout/session expiry (gate.reset()).
 */
import test, { mock } from "node:test";
import assert from "node:assert/strict";

import { createRetryGate, parseRetryAfterMs, RetryAbortedError, gatedFetch, resetRetryGate } from "./retry-gate";
import { apiGet, ApiError, isAbortError } from "./client";
import { exportScan } from "./scans";
import { fetchResources } from "./controls";

const res = (status: number, headers: Record<string, string> = {}, body: unknown = {}) =>
  ({ ok: status >= 200 && status < 300, status, headers: new Headers(headers), json: async () => body }) as Response;

function script(statuses: Array<[number, Record<string, string>?]>) {
  const calls: number[] = [];
  const f = (async () => {
    const [s, h] = statuses[Math.min(calls.length, statuses.length - 1)];
    calls.push(Date.now());
    return res(s, h);
  }) as () => Promise<Response>;
  return { f, calls };
}
const tick = (ms: number) => { mock.timers.tick(ms); return new Promise((r) => setImmediate(r)); };
const flush = () => new Promise((r) => setImmediate(r));

test.beforeEach(() => mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 }));
test.afterEach(() => { mock.timers.reset(); resetRetryGate(); });

test("parseRetryAfterMs: seconds, HTTP-date, junk, cap", () => {
  assert.equal(parseRetryAfterMs("2", 0), 2000);
  assert.equal(parseRetryAfterMs("0", 0), 0);
  assert.equal(parseRetryAfterMs("999", 0), 10_000);
  assert.equal(parseRetryAfterMs("Thu, 01 Jan 1970 00:00:05 GMT", 1000), 4000);
  assert.equal(parseRetryAfterMs("-1", 0), undefined);
  assert.equal(parseRetryAfterMs("soon", 0), undefined);
  assert.equal(parseRetryAfterMs(null, 0), undefined);
});

test("429 then 200 recovers, waiting the Retry-After", async () => {
  const gate = createRetryGate();
  const { f, calls } = script([[429, { "Retry-After": "1" }], [200]]);
  const p = gate.fetch(f, "GET");
  await flush();
  assert.equal(calls.length, 1);
  await tick(999); assert.equal(calls.length, 1);
  await tick(1);
  const r = await p;
  assert.equal(r.status, 200);
  assert.equal(calls.length, 2);
});

test("HTTP-date Retry-After is honoured", async () => {
  const gate = createRetryGate();
  const { f, calls } = script([[429, { "Retry-After": "Thu, 01 Jan 1970 00:16:43 GMT" }], [200]]);
  const p = gate.fetch(f, "GET");
  await flush(); await tick(2999); assert.equal(calls.length, 1);
  await tick(1); assert.equal((await p).status, 200);
});

test("consecutive 429s stop at 3 retries and return the 429", async () => {
  const gate = createRetryGate();
  const { f, calls } = script([[429, { "Retry-After": "1" }]]);
  const p = gate.fetch(f, "GET");
  for (let i = 0; i < 5; i++) { await flush(); await tick(1000); }
  const r = await p;
  assert.equal(r.status, 429);
  assert.equal(calls.length, 4);
});

test("total budget stops retries early", async () => {
  const gate = createRetryGate();
  const { f, calls } = script([[429, { "Retry-After": "10" }]]);
  const p = gate.fetch(f, "GET");
  for (let i = 0; i < 4; i++) { await flush(); await tick(10_000); }
  assert.equal((await p).status, 429);
  assert.equal(calls.length, 2); // 10s spent, the next 10s would pass the 15s budget
});

test("without Retry-After the backoff is jittered and bounded", async () => {
  const gate = createRetryGate({ random: () => 0.999 });
  const { f, calls } = script([[429], [200]]);
  const p = gate.fetch(f, "GET");
  await flush(); await tick(498); assert.equal(calls.length, 1);
  await tick(1); assert.equal((await p).status, 200);
});

test("only GET/HEAD are retried", async () => {
  for (const m of ["POST", "PUT", "PATCH", "DELETE"]) {
    const { f, calls } = script([[429, { "Retry-After": "0" }], [200]]);
    assert.equal((await createRetryGate().fetch(f, m)).status, 429);
    assert.equal(calls.length, 1, m);
  }
  const { f, calls } = script([[429, { "Retry-After": "0" }], [200]]);
  const p = createRetryGate().fetch(f, "HEAD");
  await flush(); await tick(0); assert.equal(calls.length, 1); await tick(500); assert.equal((await p).status, 200); assert.equal(calls.length, 2);
});

test("401, 403, 404, 400, 500 are never retried", async () => {
  for (const s of [400, 401, 403, 404, 500, 502]) {
    const { f, calls } = script([[s, { "Retry-After": "0" }], [200]]);
    assert.equal((await createRetryGate().fetch(f, "GET")).status, s);
    assert.equal(calls.length, 1, String(s));
  }
});

test("503 is retried once, and only with Retry-After", async () => {
  const none = script([[503], [200]]);
  assert.equal((await createRetryGate().fetch(none.f, "GET")).status, 503);
  assert.equal(none.calls.length, 1);
  const gate = createRetryGate();
  const { f, calls } = script([[503, { "Retry-After": "1" }]]);
  const p = gate.fetch(f, "GET");
  for (let i = 0; i < 3; i++) { await flush(); await tick(1000); }
  assert.equal((await p).status, 503);
  assert.equal(calls.length, 2);
});

test("abort cancels the wait and no retry is sent", async () => {
  const gate = createRetryGate();
  const { f, calls } = script([[429, { "Retry-After": "5" }], [200]]);
  const ac = new AbortController();
  const p = gate.fetch(f, "GET", { signal: ac.signal });
  const out = assert.rejects(p, (e: Error) => e.name === "AbortError");
  await flush(); ac.abort();
  await out;
  await tick(10_000);
  assert.equal(calls.length, 1);
});

test("an already-aborted signal sends nothing", async () => {
  const ac = new AbortController(); ac.abort();
  const { f, calls } = script([[200]]);
  await assert.rejects(createRetryGate().fetch(f, "GET", { signal: ac.signal }), (e: Error) => e.name === "AbortError");
  assert.equal(calls.length, 0);
});

test("logout (reset) during the wait does not retry, and the stale answer is not returned", async () => {
  const gate = createRetryGate();
  const { f, calls } = script([[429, { "Retry-After": "5" }], [200]]);
  const p = gate.fetch(f, "GET");
  const out = assert.rejects(p, RetryAbortedError);
  await flush(); gate.reset();
  await out;
  await tick(10_000);
  assert.equal(calls.length, 1);
});

test("a response that lands after logout is discarded", async () => {
  const gate = createRetryGate();
  let release!: (r: Response) => void;
  const f = () => new Promise<Response>((r) => { release = r; });
  const p = gate.fetch(f, "GET");
  const out = assert.rejects(p, RetryAbortedError);
  await flush(); gate.reset(); release(res(200));
  await out;
});

test("a 429 before logout does not block requests after logout and a new login", async () => {
  const gate = createRetryGate();
  const a = script([[429, { "Retry-After": "10" }], [200]]);
  const pa = gate.fetch(a.f, "GET");
  const outA = assert.rejects(pa, RetryAbortedError);
  await flush();
  assert.ok(gate.notBefore() > Date.now());
  gate.reset(); await outA;
  assert.equal(gate.notBefore(), 0);
  const b = script([[200]]);
  assert.equal((await gate.fetch(b.f, "GET")).status, 200);
  assert.equal(b.calls.length, 1);
});

test("two gates (two tenants/tabs) are independent", async () => {
  const g1 = createRetryGate(), g2 = createRetryGate();
  const a = script([[429, { "Retry-After": "5" }], [200]]);
  const p1 = g1.fetch(a.f, "GET");
  await flush();
  const b = script([[200]]);
  assert.equal((await g2.fetch(b.f, "GET")).status, 200);
  assert.equal(b.calls.length, 1);
  await tick(5000); assert.equal((await p1).status, 200);
});

test("N concurrent callers share one window and produce one retry wave, not N x M", async () => {
  const gate = createRetryGate();
  const N = 8;
  let n = 0;
  const f = async () => (++n <= N ? res(429, { "Retry-After": "2" }) : res(200));
  const ps = Array.from({ length: N }, () => gate.fetch(f, "GET"));
  await flush();
  assert.equal(n, N);
  // a latecomer during the window waits for it instead of sending
  const late = gate.fetch(f, "GET");
  await flush(); assert.equal(n, N);
  await tick(1999); assert.equal(n, N);
  await tick(1);
  const all = await Promise.all([...ps, late]);
  assert.ok(all.every((r) => r.status === 200));
  assert.equal(n, N + N + 1);
});

test("apiGet recovers from 429 and keeps retryAfterSeconds on exhaustion; the manual Retry re-runs the fetch", async () => {
  let n = 0;
  let mode: "limited" | "ok" = "limited";
  (globalThis as { fetch?: typeof fetch }).fetch = (async () => {
    n++;
    return mode === "limited" ? res(429, { "Retry-After": "1" }, { error: "rate_limited" }) : res(200, {}, { ok: 1 });
  }) as typeof fetch;
  const p = apiGet<{ ok: number }>("/api/x", "things");
  const out = assert.rejects(p, (e: unknown) => e instanceof ApiError && e.status === 429 && e.retryAfterSeconds === 1);
  for (let i = 0; i < 5; i++) { await flush(); await tick(1000); }
  await out;
  assert.equal(n, 4);
  // the "Try again" button calls the same loader (SWR mutate) once the limiter has recovered
  mode = "ok";
  assert.deepEqual(await apiGet("/api/x", "things"), { ok: 1 });
});

test("apiGet: logout during the wait rejects with an abort, never replays", async () => {
  let n = 0;
  (globalThis as { fetch?: typeof fetch }).fetch = (async () => { n++; return res(429, { "Retry-After": "5" }); }) as typeof fetch;
  const p = apiGet("/api/x", "things");
  const out = assert.rejects(p, (e: Error) => e.name === "AbortError");
  await flush(); resetRetryGate();
  await out; await tick(10_000);
  assert.equal(n, 1);
});

test("apiGet: 401 is not retried", async () => {
  let n = 0;
  (globalThis as { fetch?: typeof fetch }).fetch = (async () => { n++; return res(401, { "Retry-After": "0" }, { error: "x" }); }) as typeof fetch;
  await assert.rejects(apiGet("/api/x", "things"), (e: unknown) => e instanceof ApiError && e.status === 401);
  assert.equal(n, 1);
});

test("gatedFetch passes the method and headers through untouched", async () => {
  let seen: RequestInit | undefined;
  (globalThis as { fetch?: typeof fetch }).fetch = (async (_u: unknown, init?: RequestInit) => { seen = init; return res(200, { "X-Request-ID": "abc" }); }) as typeof fetch;
  const r = await gatedFetch("/api/x", { credentials: "same-origin", headers: { Accept: "application/json" } });
  assert.equal(r.headers.get("X-Request-ID"), "abc");
  assert.equal(seen?.credentials, "same-origin");
});

test("Retry-After 0 or a past date still waits at least 250 ms plus jitter", async () => {
  for (const ra of ["0", "Thu, 01 Jan 1970 00:00:05 GMT"]) {
    const gate = createRetryGate({ random: () => 0 });
    const { f, calls } = script([[429, { "Retry-After": ra }], [200]]);
    const p = gate.fetch(f, "GET");
    await flush(); await tick(249); assert.equal(calls.length, 1, ra);
    await tick(1); assert.equal((await p).status, 200);
    const g2 = createRetryGate({ random: () => 0.999 });
    const s2 = script([[429, { "Retry-After": ra }], [200]]);
    const p2 = g2.fetch(s2.f, "GET");
    await flush(); await tick(498); assert.equal(s2.calls.length, 1, ra);
    await tick(1); assert.equal((await p2).status, 200);
  }
});

test("writes do not wait on the 429 window (gatedFetch only gates GET/HEAD)", async () => {
  let n = 0;
  (globalThis as { fetch?: typeof fetch }).fetch = (async (_u: unknown, init?: RequestInit) => {
    n++;
    return init?.method === "POST" ? res(200) : res(429, { "Retry-After": "5" });
  }) as typeof fetch;
  const read = gatedFetch("/api/x");
  const out = assert.rejects(read, RetryAbortedError);
  await flush();
  assert.equal((await gatedFetch("/api/y", { method: "POST" })).status, 200); // not delayed by the read's window
  assert.equal(n, 2);
  resetRetryGate(); await out;
});

test("isAbortError recognises a cancel and nothing else", () => {
  assert.equal(isAbortError(new RetryAbortedError()), true);
  assert.equal(isAbortError(new ApiError(429, "x")), false);
  assert.equal(isAbortError("AbortError"), false);
});

test("exportScan: a cancel is an AbortError, not 'could not be reached'", async () => {
  (globalThis as { fetch?: typeof fetch }).fetch = (async () => res(429, { "Retry-After": "5" })) as typeof fetch;
  const p = exportScan("abc", "csv");
  const out = assert.rejects(p, (e: Error) => e.name === "AbortError" && !(e instanceof ApiError));
  await flush(); resetRetryGate(); await out;
});

test("fetchResources: logout during a 429 wait rejects with AbortError, never PartialResourcesError", async () => {
  (globalThis as { fetch?: typeof fetch }).fetch = (async (input: RequestInfo | URL) => {
    if (String(input) === "/api/controls") return res(200, {}, { controls: [{ id: "A", resourcesInScope: 1 }, { id: "B", resourcesInScope: 1 }] });
    return res(429, { "Retry-After": "5" });
  }) as typeof fetch;
  const p = fetchResources();
  const out = assert.rejects(p, (e: Error) => e.name === "AbortError");
  await flush(); await flush(); resetRetryGate();
  await out;
});

test("a reply that is retried is cancelled, even one that never ends, so its request does not stay open in the browser", async () => {
  let cancelled = false;
  const first = new Response(new ReadableStream({ cancel() { cancelled = true; } }), { status: 503, headers: { "Retry-After": "1" } });
  const replies = [first, new Response("{}", { status: 200 })];
  const p = createRetryGate().fetch(async () => replies.shift()!, "GET");
  for (let i = 0; i < 20; i++) { await Promise.resolve(); await new Promise((r) => setImmediate(r)); mock.timers.tick(1_000); }
  assert.equal((await p).status, 200);
  assert.equal(cancelled, true);
});
