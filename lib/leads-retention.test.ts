// Inbox cap, retention, body limits and ID format for /api/leads and the Company OS feed, against an in-memory Redis stub.
import test from "node:test";
import assert from "node:assert/strict";

process.env.UPSTASH_REDIS_REST_URL = "https://stub-redis.invalid";
process.env.UPSTASH_REDIS_REST_TOKEN = "stub";
delete process.env.KV_REST_API_URL;
delete process.env.KV_REST_API_TOKEN;
process.env.COMPANYOS_PULL_SECRET = "TEST-ONLY-pull-secret-0123456789abcdef-not-for-any-real-system!!";
process.env.COMPANYOS_INTAKE_SECRET = "TEST-ONLY-intake-secret-0123456789abcdef-not-for-any-real-system";

const kv = new Map<string, string>();
const lists = new Map<string, string[]>();
const ttls = new Map<string, number>();
const log: unknown[][] = [];

function run(cmd: unknown[]): unknown {
  log.push(cmd);
  const [name, key, ...a] = cmd.map((x, i) => (i === 0 ? String(x).toLowerCase() : x)) as [string, string, ...unknown[]];
  const l = () => lists.get(key) ?? [];
  switch (name) {
    case "set": {
      const o = a.slice(1).map((x) => String(x).toLowerCase());
      if (o.includes("nx") && kv.has(key)) return null;
      kv.set(key, String(a[0]));
      const ex = o.indexOf("ex");
      if (ex >= 0) ttls.set(key, Number(a.slice(1)[ex + 1]));
      return "OK";
    }
    case "get": return kv.get(key) ?? null;
    case "mget": return [key, ...a].map((k) => kv.get(String(k)) ?? null);
    case "lpush": lists.set(key, [String(a[0]), ...l()]); return l().length;
    case "lrange": { const s = Number(a[0]), e = Number(a[1]); return l().slice(s, e === -1 ? undefined : e + 1); }
    case "ltrim": lists.set(key, l().slice(Number(a[0]), Number(a[1]) + 1)); return "OK";
    case "del": for (const k of [key, ...a]) { kv.delete(String(k)); ttls.delete(String(k)); } return 1;
    default: return "OK";
  }
}
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  assert.ok(url.startsWith("https://stub-redis.invalid"));
  const parsed = JSON.parse(String(init?.body ?? "[]"));
  const body = url.endsWith("/pipeline") ? (parsed as unknown[][]).map((c) => ({ result: run(c) })) : { result: run(parsed) };
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

const post = async (body: string, ct = "application/json", ip = "198.51.100.1") => {
  const { POST } = await import("../app/api/leads/route");
  return POST(new Request("http://localhost/api/leads", { method: "POST", headers: { "content-type": ct, "cf-connecting-ip": ip }, body }) as never);
};
const lead = (n: number, extra: object = {}) => JSON.stringify({ kind: "contact", name: "T", email: `u${n}@example.com`, ...extra });

test("entries get a 30-day TTL and an unguessable id", async () => {
  const r = await post(lead(1));
  assert.equal(r.status, 201);
  const key = [...ttls.keys()].find((k) => k.startsWith("tricognita:leads:entry:"))!;
  assert.equal(ttls.get(key), 30 * 24 * 3600);
  assert.match(key, /entry:ld_[0-9a-z]+_[0-9a-f]{12}$/);
});

test("trimming past the cap records a high-water mark, deletes the entry, and the feed reports truncated", async () => {
  kv.clear(); lists.clear(); ttls.clear();
  const { submitLead, LEAD_INBOX_CAP } = await import("./leads");
  const firstIds: string[] = [];
  for (let i = 0; i < LEAD_INBOX_CAP + 2; i++) {
    const r = await submitLead({ kind: "contact", name: "T", email: `v${i}@example.com` });
    if (i < 2) firstIds.push(r.id!);
  }
  assert.equal(lists.get("tricognita:leads:inbox")!.length, LEAD_INBOX_CAP);
  for (const id of firstIds) assert.equal(kv.has(`tricognita:leads:entry:${id}`), false, "trimmed entry key kept");
  const hwm = kv.get("tricognita:leads:trimmed_hwm")!;
  assert.ok(hwm.endsWith(`|${firstIds[1]}`), "hwm is the newest trimmed lead");

  const { signPull } = await import("./company-os-export");
  const { GET } = await import("../app/api/integrations/company-os/leads/route");
  const { NextRequest } = await import("next/server");
  const pull = async (after: string, ip: string) => {
    const h = signPull(process.env.COMPANYOS_PULL_SECRET!, after, "50", Math.floor(Date.now() / 1000));
    const res = await GET(new NextRequest(`http://localhost/api/integrations/company-os/leads?limit=50&after=${encodeURIComponent(after)}`, { headers: { "x-companyos-auth": h, "cf-connecting-ip": ip } }));
    return (await res.json()).truncated as boolean;
  };
  assert.equal(await pull("2000-01-01T00:00:00.000Z|ld_aaaaaaaa", "203.0.113.1"), true, "cursor behind hwm");
  assert.equal(await pull("2099-01-01T00:00:00.000Z|ld_zzzzzzzz", "203.0.113.2"), false, "caller already past the trimmed lead");
});

test("body over 16 KB is 413, non-JSON content-type is 415, name-sized junk still validates", async () => {
  assert.equal((await post(lead(2, { use_case: "x".repeat(17000) }))).status, 413);
  assert.equal((await post(lead(3), "text/plain")).status, 415);
  assert.equal((await post(lead(4), "application/json; charset=utf-8")).status, 201);
});

test("context.team_size and timeframe over 64 characters are rejected, not truncated", async () => {
  for (const f of ["team_size", "timeframe"]) {
    const r = await post(lead(5, { context: { primary_cloud: "aws", [f]: "y".repeat(65) } }));
    assert.equal(r.status, 400, f);
    assert.equal((await r.json()).error, "too_long");
  }
});
