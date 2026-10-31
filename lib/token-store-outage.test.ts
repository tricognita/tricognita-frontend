import test, { after, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  checkJtiRevocation,
  isJtiRevoked,
  lookupRefreshToken,
  storeRefreshToken,
  consumeRefreshToken,
  revokeJti,
  revocationFailClosed,
  _resetLocalRevocations,
} from "./token-store";
import { redisTimeoutMs, DEFAULT_REDIS_TIMEOUT_MS } from "./redis-client";

// LOCAL ONLY. The real @upstash/redis client talks to a fake Upstash-style REST server that can hang, answer 500,
// 429 (quota), 401, or garbage, and then recover. This exercises the client's timeout/retry and the token store's
// policy. It is NOT Upstash: real latency, regional replicas, quotas and TLS are HOSTED-UNTESTED.

type Mode = "ok" | "http500" | "quota" | "unauth" | "garbage" | "hang" | { slow: number };
let mode: Mode = "ok";
const revoked = new Set<string>();
const store = new Map<string, string>();
let hits = 0;
const sockets = new Set<import("node:net").Socket>();

const server = http.createServer((req, res) => {
  hits++;
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const send = () => {
      if (mode === "hang") return; // never answer
      if (mode === "http500") { res.writeHead(500, { "content-type": "application/json" }); return void res.end(JSON.stringify({ error: "ERR internal" })); }
      if (mode === "quota") { res.writeHead(429, { "content-type": "application/json" }); return void res.end(JSON.stringify({ error: "ERR max daily request limit exceeded. Limit: 500000, Usage: 500000." })); }
      if (mode === "unauth") { res.writeHead(401, { "content-type": "application/json" }); return void res.end(JSON.stringify({ error: "WRONGPASS invalid or missing auth token" })); }
      if (mode === "garbage") { res.writeHead(200, { "content-type": "text/html" }); return void res.end("<html>gateway</html>"); }
      const run = (cmd: string[]): unknown => {
        const [rawOp, key, val] = cmd; const op = String(rawOp).toUpperCase();
        if (op === "GET") return key.startsWith("jti:rev:") ? (revoked.has(key.slice(8)) ? "1" : null) : (store.get(key) ?? null);
        if (op === "SET") { store.set(key, val); return "OK"; }
        if (op === "DEL") return store.delete(key) ? 1 : 0;
        return null;
      };
      // The client auto-pipelines: /pipeline takes an array of commands and answers an array of {result}.
      const parsed = JSON.parse(body) as string[] | string[][];
      const out = req.url?.startsWith("/pipeline") || req.url?.startsWith("/multi-exec")
        ? (parsed as string[][]).map((c) => ({ result: run(c) }))
        : { result: run(parsed as string[]) };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(out));
    };
    if (typeof mode === "object") setTimeout(send, mode.slow); else send();
  });
});
server.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); });

const TIMEOUT = 300;
const WORST_CASE_MS = 2 * TIMEOUT + 50; // one attempt + one retry + backoff
const SLACK_MS = 700;
const saved: Record<string, string | undefined> = {};

before(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  for (const k of ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "KV_REST_API_URL", "KV_REST_API_TOKEN", "REDIS_TIMEOUT_MS", "REVOCATION_FAIL_CLOSED"]) saved[k] = process.env[k];
  delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN;
  process.env.UPSTASH_REDIS_REST_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.UPSTASH_REDIS_REST_TOKEN = "fake-local-token";
  process.env.REDIS_TIMEOUT_MS = String(TIMEOUT);
});
after(async () => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  for (const s of sockets) s.destroy();
  await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(() => { mode = "ok"; revoked.clear(); store.clear(); hits = 0; _resetLocalRevocations(); process.env.REVOCATION_FAIL_CLOSED = "true"; });

async function timed<T>(f: () => Promise<T>): Promise<{ v: T; ms: number }> {
  const t = Date.now();
  const v = await f();
  return { v, ms: Date.now() - t };
}

// ── policy switch ────────────────────────────────────────────────────────────

test("policy: fails CLOSED by default in every environment; only the exact string 'false' opens it", () => {
  assert.equal(revocationFailClosed({}), true, "unset is closed");
  assert.equal(revocationFailClosed({ REVOCATION_FAIL_CLOSED: undefined }), true);
  assert.equal(revocationFailClosed({ REVOCATION_FAIL_CLOSED: "" }), true);
  for (const v of ["true", "TRUE", "1", "flase", "False", " false"]) assert.equal(revocationFailClosed({ REVOCATION_FAIL_CLOSED: v }), true, v);
  assert.equal(revocationFailClosed({ REVOCATION_FAIL_CLOSED: "false" }), false, "only the exact 'false' opens it");
});

test("default policy with the real process env: unset closes, 'false' opens (store unavailable)", async () => {
  mode = "ok";
  const keep = process.env.REVOCATION_FAIL_CLOSED, keepU = process.env.UPSTASH_REDIS_REST_URL;
  try {
    delete process.env.REVOCATION_FAIL_CLOSED; delete process.env.UPSTASH_REDIS_REST_URL; delete process.env.KV_REST_API_URL;
    assert.equal(await checkJtiRevocation("x"), "unavailable", "no store + unset => refused");
    process.env.REVOCATION_FAIL_CLOSED = "false";
    assert.equal(await checkJtiRevocation("x"), "clear", "explicit false => open");
  } finally {
    if (keep === undefined) delete process.env.REVOCATION_FAIL_CLOSED; else process.env.REVOCATION_FAIL_CLOSED = keep;
    if (keepU !== undefined) process.env.UPSTASH_REDIS_REST_URL = keepU;
  }
});

test("timeout setting: whole numbers 100..10000, anything else is the default", () => {
  assert.equal(redisTimeoutMs({}), DEFAULT_REDIS_TIMEOUT_MS);
  assert.equal(redisTimeoutMs({ REDIS_TIMEOUT_MS: "250" }), 250);
  for (const bad of ["99", "10001", "-5", "1.5", "abc", "", "0x10", " 300"]) assert.equal(redisTimeoutMs({ REDIS_TIMEOUT_MS: bad }), DEFAULT_REDIS_TIMEOUT_MS, bad);
});

// ── healthy ──────────────────────────────────────────────────────────────────

test("healthy: a clear jti is clear, a revoked jti is revoked", async () => {
  revoked.add("bad");
  assert.equal(await checkJtiRevocation("good"), "clear");
  assert.equal(await checkJtiRevocation("bad"), "revoked");
  assert.equal(await isJtiRevoked("bad"), true);
  assert.equal(await isJtiRevoked("good"), false);
});

test("latency below the timeout is tolerated and the answer is still correct", async () => {
  mode = { slow: 120 }; revoked.add("bad");
  const { v, ms } = await timed(() => checkJtiRevocation("bad"));
  assert.equal(v, "revoked");
  assert.ok(ms >= 100 && ms < TIMEOUT + SLACK_MS, `took ${ms} ms`);
  assert.equal(await checkJtiRevocation("good"), "clear");
});

// ── outage modes: fail closed (the production policy) ────────────────────────

for (const m of ["http500", "quota", "unauth", "garbage"] as const) {
  test(`fail closed: ${m} -> unavailable (never 'clear'); fail open -> clear`, async () => {
    mode = m;
    assert.equal(await checkJtiRevocation("any"), "unavailable");
    assert.equal(await isJtiRevoked("any"), true);
    process.env.REVOCATION_FAIL_CLOSED = "false";
    assert.equal(await checkJtiRevocation("any"), "clear", "explicit 'false' preserves availability, bounded by the 15-minute access token");
  });
}

test("timeout: a hung database is answered within 2 x timeout + backoff, then unavailable", async () => {
  mode = "hang";
  const { v, ms } = await timed(() => checkJtiRevocation("any"));
  assert.equal(v, "unavailable");
  assert.ok(ms >= TIMEOUT - 50, `answered after only ${ms} ms: the timeout is not being applied`);
  assert.ok(ms < WORST_CASE_MS + SLACK_MS, `took ${ms} ms, worst case should be about ${WORST_CASE_MS} ms`);
  // @upstash/redis 1.37.0 throws an aborted request immediately (only network errors are retried), so a hang costs
  // ONE timeout, not two. Asserting 1 keeps the documented bound honest if the client's behaviour ever changes.
  assert.equal(hits, 1, `a timed-out request must not be retried; saw ${hits} requests`);
  assert.ok(ms < TIMEOUT + SLACK_MS, `a hang should cost about one timeout, took ${ms} ms`);
});

test("connection refused: unavailable, quickly", async () => {
  const saveUrl = process.env.UPSTASH_REDIS_REST_URL;
  process.env.UPSTASH_REDIS_REST_URL = "http://127.0.0.1:1"; // nothing listens on port 1
  try {
    const { v, ms } = await timed(() => checkJtiRevocation("any"));
    assert.equal(v, "unavailable");
    assert.ok(ms < WORST_CASE_MS + SLACK_MS, `took ${ms} ms`);
  } finally { process.env.UPSTASH_REDIS_REST_URL = saveUrl; }
});

test("not configured: unavailable under fail closed, clear under fail open", async () => {
  const u = process.env.UPSTASH_REDIS_REST_URL, t = process.env.UPSTASH_REDIS_REST_TOKEN;
  delete process.env.UPSTASH_REDIS_REST_URL; delete process.env.UPSTASH_REDIS_REST_TOKEN;
  try {
    assert.equal(await checkJtiRevocation("any"), "unavailable");
    process.env.REVOCATION_FAIL_CLOSED = "false";
    assert.equal(await checkJtiRevocation("any"), "clear");
  } finally { process.env.UPSTASH_REDIS_REST_URL = u; process.env.UPSTASH_REDIS_REST_TOKEN = t; }
});

test("a revocation recorded locally still wins during an outage (it only ever adds)", async () => {
  mode = "hang";
  await revokeJti("local", 60).catch(() => {}); // the shared write fails; the local list is written first
  mode = "http500";
  assert.equal(await checkJtiRevocation("local"), "revoked");
});

// ── recovery ─────────────────────────────────────────────────────────────────

test("recovery: the client is not wedged by an outage; the next call after it ends is answered normally", async () => {
  revoked.add("bad");
  mode = "hang";
  assert.equal(await checkJtiRevocation("bad"), "unavailable");
  mode = "quota";
  assert.equal(await checkJtiRevocation("bad"), "unavailable");
  mode = "ok";
  assert.equal(await checkJtiRevocation("bad"), "revoked");
  assert.equal(await checkJtiRevocation("good"), "clear");
});

test("concurrent checks during a hang all resolve within the bound (no pile-up past the timeout)", async () => {
  mode = "hang";
  const { v, ms } = await timed(() => Promise.all(Array.from({ length: 25 }, (_, i) => checkJtiRevocation(`j${i}`))));
  assert.ok(v.every((s) => s === "unavailable"));
  assert.ok(ms < WORST_CASE_MS + SLACK_MS * 2, `25 concurrent checks took ${ms} ms`);
});

// ── refresh-token store: an outage is an error, never 'not found' ────────────

test("lookupRefreshToken REJECTS on an outage (503 upstream) and returns null only when Redis says there is none", async () => {
  assert.equal(await lookupRefreshToken("tok-a"), null);
  mode = "http500";
  await assert.rejects(() => lookupRefreshToken("tok-a"));
  mode = "quota";
  await assert.rejects(() => lookupRefreshToken("tok-a"));
  mode = "hang";
  await assert.rejects(() => lookupRefreshToken("tok-a"));
  mode = "ok";
  assert.equal(await lookupRefreshToken("tok-a"), null);
});

test("storeRefreshToken and consumeRefreshToken reject on an outage; nothing is half-done", async () => {
  const rec = { email: "a@x.test", role: "VIEWER", tenantId: "t", accessJti: "", createdAt: 1, ip: "", ua: "" };
  mode = "http500";
  await assert.rejects(() => storeRefreshToken("tok-b", rec));
  await assert.rejects(() => consumeRefreshToken("tok-b"));
  mode = "ok";
  assert.equal(await consumeRefreshToken("tok-b"), false, "nothing was stored while down");
  await storeRefreshToken("tok-b", rec);
  assert.deepEqual(await lookupRefreshToken("tok-b"), rec);
  assert.equal(await consumeRefreshToken("tok-b"), true);
  assert.equal(await consumeRefreshToken("tok-b"), false, "second consumer loses");
});
