import { test, expect } from "@playwright/test";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { newClient } from "../support/api";

// Sign-in and bootstrap-reset throttling. LOCAL, Redis-backed disposable stack (the stack sets BFF_EDGE_SECRET to a
// disposable value standing in for the Cloudflare rule's secret).
//  - a guessed account locks after 10 failures whatever address they come from;
//  - callers with no trusted address (all share ONE bucket) cannot lock everyone else out of signing in;
//  - a trusted address that keeps failing is throttled while another address is not;
//  - repeated wrong bootstrap tokens are throttled.
const EDGE_SECRET = process.env["E2E_EDGE_SECRET"] ?? "e2e-edge-secret-not-a-real-secret";
const RURL = process.env["E2E_REDIS_REST_URL"]!;
const RTOK = process.env["E2E_REDIS_REST_TOKEN"]!;
test.skip(!RURL, "needs the Redis-backed stack");
test.describe.configure({ mode: "serial" });

const P = "rl:v3:";
const stamp = Date.now();
const trusted = (ip: string) => ({ "cf-connecting-ip": ip, "x-cloudflare-secret": EDGE_SECRET });

async function redis(cmd: Array<string | number>): Promise<unknown> {
  const r = await fetch(RURL, { method: "POST", headers: { Authorization: `Bearer ${RTOK}`, "Content-Type": "application/json" }, body: JSON.stringify(cmd) });
  const j = (await r.json()) as { result?: unknown; error?: string };
  if (!r.ok || j.error) throw new Error(`redis ${cmd[0]} failed: ${r.status} ${j.error ?? ""}`);
  return j.result;
}
async function clearKeys(...keys: string[]) { for (const k of keys) { await redis(["DEL", `${P}${k}`]); await redis(["DEL", `${P}lock:${k}`]); } }
async function signIn(email: string, password: string, headers: Record<string, string> = {}): Promise<number> {
  const c = await newClient();
  const r = await c.post("/api/auth/login", { data: { email, password }, headers });
  const s = r.status();
  await c.dispose();
  return s;
}
const ghost = (n: number) => `nobody.${stamp}.${n}@acme.e2e.test`;

test.afterAll(async () => {
  await clearKeys("ip:unattributed", "ip:203.0.113.71", "ip:203.0.113.72", "bootstrap-reset:unattributed", `email:${PERSONAS.viewerA.email}`);
  for (let i = 0; i < 40; i++) await clearKeys(`email:${ghost(i)}`);
  await clearKeys(`email:guess.${stamp}@acme.e2e.test`);
});

test("one guessed account locks after repeated failures, even from many different trusted addresses", async () => {
  const email = `guess.${stamp}@acme.e2e.test`;
  const codes: number[] = [];
  for (let i = 0; i < 14; i++) codes.push(await signIn(email, "wrong-password-xx", trusted(`198.51.100.${10 + i}`)));
  expect(codes.includes(429), `per-account lock: ${codes}`).toBe(true);
  expect(codes.slice(0, 8).every((c) => c === 401), `early failures are plain 401s: ${codes}`).toBe(true);
});

test("callers with no trusted address cannot lock everyone else out of signing in", async () => {
  await clearKeys("ip:unattributed");
  const codes: number[] = [];
  for (let i = 0; i < 25; i++) codes.push(await signIn(ghost(i), "wrong-password-xx")); // 25 failures, 25 different accounts, no secret
  expect(codes.every((c) => c === 401), `no shared lockout: ${codes}`).toBe(true);
  await clearKeys(`email:${PERSONAS.viewerA.email}`);
  expect(await signIn(PERSONAS.viewerA.email, PERSONA_PW), "an honest user still signs in").toBe(200);
});

test("a trusted address that keeps failing is throttled, another trusted address is not", async () => {
  await clearKeys("ip:203.0.113.71", "ip:203.0.113.72");
  const codes: number[] = [];
  for (let i = 20; i < 36; i++) codes.push(await signIn(ghost(i), "wrong-password-xx", trusted("203.0.113.71")));
  expect(codes.includes(429), `noisy trusted address: ${codes}`).toBe(true);
  await clearKeys(`email:${PERSONAS.viewerA.email}`);
  expect(await signIn(PERSONAS.viewerA.email, PERSONA_PW, trusted("203.0.113.72")), "a different address is fine").toBe(200);
  expect(await signIn(PERSONAS.viewerA.email, PERSONA_PW, trusted("203.0.113.71")), "the throttled address is refused even with a right password").toBe(429);
});

test("bootstrap-reset: repeated wrong tokens are throttled and never succeed", async () => {
  await clearKeys("bootstrap-reset:unattributed");
  const codes: number[] = [];
  for (let i = 0; i < 14; i++) {
    const c = await newClient();
    const r = await c.post("/api/auth/bootstrap-reset", { data: { token: `wrong-token-${i}-`.padEnd(40, "x"), email: "x@acme.e2e.test", password: "Whatever-12345-x" } });
    codes.push(r.status());
    await c.dispose();
  }
  expect(codes.includes(401), `wrong tokens are refused: ${codes}`).toBe(true);
  expect(codes.includes(429), `then throttled: ${codes}`).toBe(true);
  expect(codes.some((c) => c >= 200 && c < 300), `never succeeds: ${codes}`).toBe(false);
});
