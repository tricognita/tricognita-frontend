// Product-side end to end, synthetic data only: enquiries submitted through the real /api/leads route land in the
// lead store, then Company OS's pull (played by this test, signed exactly as the contract says) exports them once.
// The store is an in-memory stand-in for Upstash's REST API on an .invalid host: no network, nothing real is written.
// Test secrets are the values printed in the contract (section 7); never configured anywhere deployed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

const PULL = "TEST-ONLY-pull-secret-0123456789abcdef-not-for-any-real-system!!";
const INTAKE = "TEST-ONLY-intake-secret-0123456789abcdef-not-for-any-real-system";
process.env.UPSTASH_REDIS_REST_URL = "https://stub-redis.invalid";
process.env.UPSTASH_REDIS_REST_TOKEN = "stub";
for (const k of ["KV_REST_API_URL", "KV_REST_API_TOKEN"]) delete process.env[k];
process.env.COMPANYOS_PULL_SECRET = PULL;
process.env.COMPANYOS_INTAKE_SECRET = INTAKE;

// ── in-memory Upstash ──
const strings = new Map<string, string>();
const lists = new Map<string, string[]>();
let storeDown = false;
function exec(cmd: unknown[]): unknown {
  const [name, ...a] = cmd.map((x, i) => (i === 0 ? String(x).toLowerCase() : x)) as [string, ...string[]];
  switch (name) {
    case "set": {
      const nx = a.slice(2).some((x) => String(x).toLowerCase() === "nx");
      if (nx && strings.has(a[0])) return null;
      strings.set(a[0], a[1]);
      return "OK";
    }
    case "lpush": { const l = lists.get(a[0]) ?? []; l.unshift(a[1]); lists.set(a[0], l); return l.length; }
    case "ltrim": { const l = lists.get(a[0]) ?? []; lists.set(a[0], l.slice(Number(a[1]), Number(a[2]) + 1)); return "OK"; }
    case "lrange": { const l = lists.get(a[0]) ?? []; const e = Number(a[2]); return l.slice(Number(a[1]), e === -1 ? undefined : e + 1); }
    case "get": return strings.get(a[0]) ?? null;
    case "mget": return a.map((k) => strings.get(k) ?? null);
    default: return "OK";
  }
}
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  assert.ok(url.startsWith("https://stub-redis.invalid"), `unexpected network call to ${url}`);
  if (storeDown) return new Response("down", { status: 503 });
  const body = JSON.parse(String(init?.body ?? "[]"));
  const out = url.endsWith("/pipeline") ? (body as unknown[][]).map((c) => ({ result: exec(c) })) : { result: exec(body) };
  return new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

// ── helpers ──
let ipN = 0;
async function submit(body: Record<string, unknown>) {
  const { POST } = await import("../app/api/leads/route");
  const { NextRequest } = await import("next/server");
  return POST(new NextRequest("http://localhost/api/leads", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": `198.51.100.${++ipN}`, referer: "https://staging.tricognita.com/contact?x=1", "user-agent": "synthetic-ua" },
    body: JSON.stringify(body),
  }));
}
const sign = (secret: string, msg: string) => createHmac("sha256", secret).update(msg).digest("hex");
async function pull(after: string, limit = "50", opts: { secret?: string; t?: number } = {}) {
  const { GET } = await import("../app/api/integrations/company-os/leads/route");
  const { NextRequest } = await import("next/server");
  const t = opts.t ?? Math.floor(Date.now() / 1000);
  const v1 = sign(opts.secret ?? PULL, `GET\n/api/integrations/company-os/leads\n${after}\n${limit}\n${t}`);
  const q = `?after=${encodeURIComponent(after)}&limit=${limit}`;
  return GET(new NextRequest(`http://localhost/api/integrations/company-os/leads${q}`, { headers: { "x-companyos-auth": `t=${t},v1=${v1}`, "cf-connecting-ip": "203.0.113.50" } }));
}
const verifyEnvelope = (l: { envelope: string; signature: string }) => {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(l.signature)!;
  assert.ok(Math.abs(Date.now() / 1000 - Number(m[1])) < 60, "signed at response time");
  return sign(INTAKE, `${m[1]}.${l.envelope}`) === m[2];
};

test("synthetic enquiries submitted through the product form are exported once, in order, signed, and a second pull yields nothing", async () => {
  const mk = (n: number) => ({ kind: "scoping_call", name: `Synthetic ${n}`, email: `synthetic${n}@example.invalid`, company: `Example Co ${n}`, use_case: `Synthetic enquiry ${n}.\nSecond line.` });
  for (const n of [1, 2, 3]) {
    assert.equal((await submit(mk(n))).status, 201);
    await new Promise((r) => setTimeout(r, 5)); // distinct submitted_at
  }

  const r1 = await pull("", "2");
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get("cache-control"), "no-store");
  const b1 = await r1.json();
  assert.equal(b1.schema, "tricognita.lead-pull.v1");
  assert.equal(b1.leads.length, 2);
  assert.equal(b1.more, true);
  assert.equal(b1.truncated, false);
  const env1 = b1.leads.map((l: { envelope: string }) => JSON.parse(l.envelope));
  assert.deepEqual(env1.map((e: { name: string }) => e.name), ["Synthetic 1", "Synthetic 2"], "oldest first");
  assert.equal(env1[0].schema, "tricognita.lead.v1");
  assert.equal(env1[0].kind, "scoping_call");
  assert.equal(env1[0].source_page, "/contact");
  assert.equal(env1[0].message, "Synthetic enquiry 1.\nSecond line.");
  assert.ok(b1.leads.every(verifyEnvelope), "every envelope verifies with the intake secret over the exact string sent");
  assert.ok(!b1.leads.some((l: { envelope: string }) => /synthetic-ua|198\.51\.100|status|notes/.test(l.envelope)), "nothing beyond the contract's fields");

  // Retry with the same cursor (Company OS crashed before acknowledging): same leads, no gap, no duplicate.
  const again = await (await pull("", "2")).json();
  assert.deepEqual(again.leads.map((l: { envelope: string }) => l.envelope), b1.leads.map((l: { envelope: string }) => l.envelope));
  assert.equal(again.next_cursor, b1.next_cursor);

  // Acknowledge by sending the cursor; the rest arrives.
  const b2 = await (await pull(b1.next_cursor, "2")).json();
  assert.deepEqual(b2.leads.map((l: { envelope: string }) => JSON.parse(l.envelope).name), ["Synthetic 3"]);
  assert.equal(b2.more, false);

  // Second pull from the new cursor creates nothing and returns the cursor it received.
  const b3 = await (await pull(b2.next_cursor, "2")).json();
  assert.deepEqual(b3.leads, []);
  assert.equal(b3.next_cursor, b2.next_cursor);
});

test("a wrong pull secret and a stale timestamp are refused; a tampered envelope no longer verifies", async () => {
  assert.equal((await pull("", "50", { secret: "x".repeat(40) })).status, 401);
  assert.equal((await pull("", "50", { t: Math.floor(Date.now() / 1000) - 1000 })).status, 401);
  const b = await (await pull("", "50")).json();
  const l = b.leads[0];
  assert.equal(verifyEnvelope({ envelope: l.envelope.replace("Synthetic 1", "Synthetic X"), signature: l.signature }), false);
});

test("store down after a successful authentication: 503, not an empty list", async () => {
  storeDown = true;
  try { assert.equal((await pull("", "50")).status, 503); } finally { storeDown = false; }
});

test.after(() => { globalThis.fetch = realFetch; });

test("an over-long enquiry field is rejected with 400 before anything is stored (acceptance LF-D1)", async () => {
  for (const [field, len] of [["use_case", 2001], ["company", 201], ["name", 121]] as const) {
    const res = await submit({ kind: "scoping_call", name: "Oversize Synthetic", email: "oversize@example.invalid", [field]: "x".repeat(len) });
    assert.equal(res.status, 400, field);
    assert.equal((await res.json()).error, "too_long", field);
  }
  const ok = await submit({ kind: "scoping_call", name: "Limit Synthetic", email: "limit@example.invalid", use_case: "x".repeat(2000) });
  assert.ok(ok.status < 300, "a field exactly at the limit is still accepted");
});
