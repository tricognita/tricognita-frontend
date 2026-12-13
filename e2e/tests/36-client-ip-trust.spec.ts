import { test, expect } from "@playwright/test";
import { createHash } from "node:crypto";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { NEW_PW } from "../support/env";
import { newClient, login, createSettledUser, cookieValue } from "../support/api";

// Client-address trust (lib/client-ip.ts): a caller outside our proxy cannot choose its rate-limit bucket, cannot lock
// another address out, and cannot write a forged address into the stored refresh record. LOCAL evidence: the stack
// sets BFF_EDGE_SECRET to a disposable value, standing in for the secret a Cloudflare rule would add. This says
// nothing about Vercel's or Cloudflare's real header behaviour (UNVERIFIED, hosted).
const EDGE_SECRET = process.env["E2E_EDGE_SECRET"] ?? "e2e-edge-secret-not-a-real-secret";
const RURL = process.env["E2E_REDIS_REST_URL"]!;
const RTOK = process.env["E2E_REDIS_REST_TOKEN"]!;
test.skip(!RURL, "needs the Redis-backed stack");
test.describe.configure({ mode: "serial" });

const PREFIX = "rl:v3:";
const BUCKET = (ip: string) => [`${PREFIX}refresh:ip:${ip}`, `${PREFIX}lock:refresh:ip:${ip}`];
const stamp = Date.now();

async function redis(cmd: Array<string | number>): Promise<unknown> {
  const r = await fetch(RURL, { method: "POST", headers: { Authorization: `Bearer ${RTOK}`, "Content-Type": "application/json" }, body: JSON.stringify(cmd) });
  const j = (await r.json()) as { result?: unknown; error?: string };
  if (!r.ok || j.error) throw new Error(`redis ${cmd[0]} failed: ${r.status} ${j.error ?? ""}`);
  return j.result;
}
async function clear(...ips: string[]) {
  for (const ip of ips) for (const k of BUCKET(ip)) await redis(["DEL", k]);
}
/** Refusals (junk refresh cookie) with the given headers; returns the status of each. */
async function hammer(n: number, headers: (i: number) => Record<string, string>): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const r = await (await newClient()).post("/api/auth/refresh", { headers: { Cookie: "trico_refresh=junk", ...headers(i) }, data: {} });
    out.push(r.status());
  }
  return out;
}

test.beforeEach(async () => { await clear("unattributed", "203.0.113.55", "203.0.113.56"); });
test.afterAll(async () => { await clear("unattributed", "203.0.113.55", "203.0.113.56"); });

test("rotating forged addresses with no edge secret cannot dodge the cap: they all share one bucket", async () => {
  const statuses = await hammer(40, (i) => ({ "cf-connecting-ip": `203.0.113.${100 + i}` }));
  expect(statuses.slice(0, 20).every((s) => s === 401), `early: ${statuses.slice(0, 20)}`).toBe(true);
  expect(statuses.includes(429), `a fresh forged address must not reset the bucket: ${statuses}`).toBe(true);
});

test("a wrong or partial edge secret is treated exactly like none", async () => {
  for (const secret of ["wrong-secret-value-0000000", EDGE_SECRET.slice(0, -1), EDGE_SECRET + "x"]) {
    await clear("unattributed");
    const statuses = await hammer(40, (i) => ({ "cf-connecting-ip": `203.0.113.${150 + i}`, "x-cloudflare-secret": secret }));
    expect(statuses.includes(429), `secret ${secret.length} chars: ${statuses}`).toBe(true);
  }
});

test("an outside caller cannot lock a victim's address out by forging it", async () => {
  const victim = "203.0.113.55";
  const forged = await hammer(40, () => ({ "cf-connecting-ip": victim })); // no secret: lands in the unattributed bucket
  expect(forged.includes(429), "the forger throttles only itself").toBe(true);
  expect(await redis(["EXISTS", ...BUCKET(victim)])).toBe(0);
  // The victim, arriving through our proxy (secret present), is not throttled.
  const honest = await hammer(1, () => ({ "cf-connecting-ip": victim, "x-cloudflare-secret": EDGE_SECRET }));
  expect(honest, "the victim's own bucket is untouched").toEqual([401]);
});

test("through the proxy, addresses stay separate buckets and the cap still applies per address", async () => {
  const noisy = "203.0.113.56";
  const statuses = await hammer(40, () => ({ "cf-connecting-ip": noisy, "x-cloudflare-secret": EDGE_SECRET }));
  expect(statuses.includes(429), `trusted path still throttles a noisy address: ${statuses}`).toBe(true);
  const other = await hammer(1, () => ({ "cf-connecting-ip": "198.51.100.77", "x-cloudflare-secret": EDGE_SECRET }));
  expect(other, "another address is unaffected").toEqual([401]);
  await clear("198.51.100.77");
});

test("an invalid address is never used as a limiter key, even with the edge secret", async () => {
  const junk = ["not-an-ip", "203.0.113.9, 198.51.100.1", "x".repeat(300), "999.1.1.1"];
  await hammer(8, (i) => ({ "cf-connecting-ip": junk[i % junk.length], "x-cloudflare-secret": EDGE_SECRET }));
  const keys = (await redis(["KEYS", `${PREFIX}*refresh:ip:*`])) as string[];
  const allowed = new Set([...BUCKET("unattributed")]);
  const stray = keys.filter((k) => !allowed.has(k) && !/\.\d+$/.test(k) && !k.endsWith(":198.51.100.77"));
  expect(stray.filter((k) => /not-an-ip|x{20}|,|999/.test(k)), `forged text became a key: ${stray}`).toEqual([]);
});

test("the stored refresh record carries the trusted address, never a forged one", async () => {
  const admin = await newClient();
  expect((await login(admin, PERSONAS.adminA.email, PERSONA_PW)).status).toBe(200);
  const email = `ip.trust.${stamp}@acme.e2e.test`;
  const u = await createSettledUser(admin, { name: "Ip trust", email, role: "VIEWER", password: NEW_PW });
  const recordIp = async (headers: Record<string, string>) => {
    const c = await newClient();
    const r = await c.post("/api/auth/login", { data: { email, password: NEW_PW }, headers });
    expect(r.status(), await r.text()).toBe(200);
    const token = await cookieValue(c, "trico_refresh");
    const raw = (await redis(["GET", `rtk:${createHash("sha256").update(token).digest("hex")}`])) as string;
    return (JSON.parse(raw) as { ip: string }).ip;
  };
  expect(await recordIp({ "cf-connecting-ip": "203.0.113.200" }), "forged, no secret").toBe("unattributed");
  expect(await recordIp({ "cf-connecting-ip": "203.0.113.201", "x-cloudflare-secret": EDGE_SECRET }), "through the proxy").toBe("203.0.113.201");
  expect(await recordIp({ "cf-connecting-ip": "203.0.113.202", "x-cloudflare-secret": "wrong-wrong-wrong-wrong" }), "wrong secret").toBe("unattributed");
  await admin.delete(`/api/auth/users/${u.id}`);
});
