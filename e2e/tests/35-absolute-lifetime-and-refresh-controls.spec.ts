import { test, expect, request } from "@playwright/test";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { NEW_PW, BASE } from "../support/env";
import { newClient, login, createSettledUser, cookieValue, refreshWith, type Json } from "../support/api";

// S3 (30-day absolute session lifetime), refresh controls, and S11 (a revocation recorded in Redis by ANOTHER
// instance must be honoured). Real Go + Postgres + Redis behind the Upstash-compatible gateway: LOCAL evidence only.
// Over-age tokens are minted with the disposable stack's throwaway signing value, which is exactly what a client
// holds after the real 30 days pass; this suite does not wait 30 days.
const SECRET = process.env["SENTINEL_JIT_SECRET"]!;
const RURL = process.env["E2E_REDIS_REST_URL"]!;
const RTOK = process.env["E2E_REDIS_REST_TOKEN"]!;
test.skip(!RURL, "needs the Redis-backed stack");

// The stack sets BFF_EDGE_SECRET to this disposable value; a request that carries it is "through our Cloudflare" and
// its cf-connecting-ip is trusted (lib/client-ip.ts).
const EDGE_SECRET = process.env["E2E_EDGE_SECRET"] ?? "e2e-edge-secret-not-a-real-secret";

const DAY = 86_400;
const ABS = 30 * DAY;
const stamp = Date.now();
const nowSec = () => Math.floor(Date.now() / 1000);
const b64 = (x: Buffer | string) => (typeof x === "string" ? Buffer.from(x) : x).toString("base64url");
const decode = (t: string): Json => JSON.parse(Buffer.from(t.split(".")[0], "base64url").toString());
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function mintRefresh(email: string, o: { at: number | null; iat?: number; exp?: number; sat?: number }): string {
  const iat = o.iat ?? nowSec();
  const payload = b64(JSON.stringify({
    email, role: "VIEWER", tenantId: PERSONAS.adminA.tenant, jti: randomBytes(16).toString("hex"),
    iat, exp: o.exp ?? iat + 7 * DAY, ...(o.at === null ? {} : { at: o.at }), ...(o.sat === undefined ? {} : { sat: o.sat }),
  }));
  return `${payload}.${b64(createHmac("sha256", `${SECRET}:refresh`).update(payload).digest())}`;
}
async function redis(cmd: Array<string | number>): Promise<unknown> {
  const r = await fetch(RURL, { method: "POST", headers: { Authorization: `Bearer ${RTOK}`, "Content-Type": "application/json" }, body: JSON.stringify(cmd) });
  const j = (await r.json()) as { result?: unknown; error?: string };
  if (!r.ok || j.error) throw new Error(`redis ${cmd[0]} failed: ${r.status} ${j.error ?? ""}`); // a silent no-op here would fake a pass or a fail
  return j.result;
}
async function register(token: string, email: string, ttl = 120) {
  const key = `rtk:${createHash("sha256").update(token).digest("hex")}`;
  await redis(["SET", key, JSON.stringify({ email, role: "VIEWER", tenantId: PERSONAS.adminA.tenant, accessJti: "", createdAt: nowSec(), ip: "", ua: "" }), "EX", ttl]);
}
async function adminClient() {
  const a = await newClient();
  expect((await login(a, PERSONAS.adminA.email, PERSONA_PW)).status).toBe(200);
  return a;
}
async function user(tag: string) {
  const admin = await adminClient();
  const email = `life.${tag}.${stamp}@acme.e2e.test`;
  const u = await createSettledUser(admin, { name: `Life ${tag}`, email, role: "VIEWER", password: NEW_PW });
  return { admin, email, ...u };
}
function setCookies(r: { headersArray(): Array<{ name: string; value: string }> }, name: string): string | undefined {
  const line = r.headersArray().filter((h) => h.name.toLowerCase() === "set-cookie").map((h) => h.value).find((v) => v.startsWith(`${name}=`));
  return line?.split(";")[0].slice(name.length + 1);
}

test("rotation never extends the session: the sign-in time is copied unchanged through every refresh", async () => {
  const u = await user("rot");
  const t0 = decode(await cookieValue(u.client, "trico_refresh"));
  expect(Math.abs(t0.at - nowSec()), "at is the sign-in time").toBeLessThan(30);
  expect(t0.exp - t0.iat).toBe(7 * DAY);
  let prev = t0;
  for (let i = 0; i < 3; i++) {
    await sleep(1100); // so that iat visibly moves
    const r = await u.client.post("/api/auth/refresh", { data: {} });
    expect(r.status(), `rotation ${i + 1}`).toBe(200);
    const next = decode(await cookieValue(u.client, "trico_refresh"));
    expect(next.at, "original authentication time must not move").toBe(t0.at);
    expect(next.iat).toBeGreaterThanOrEqual(prev.iat); // pinned to the account's last session cut-off, so it may repeat
    expect(next.exp).toBeLessThanOrEqual(t0.at + ABS);
    const access = decode(await cookieValue(u.client, "trico_session"));
    expect(access.exp - access.iat).toBeLessThanOrEqual(15 * 60);
    prev = next;
  }
  await u.admin.delete(`/api/auth/users/${u.id}`);
});

test("expiry boundary: a session authenticated 30 days ago (to the second) or longer is refused", async () => {
  const email = `life.old.${stamp}@acme.e2e.test`;
  for (const at of [nowSec() - ABS - 1, nowSec() - ABS, nowSec() - ABS - 5 * DAY]) {
    const r = await refreshWith(await newClient(), mintRefresh(email, { at }));
    expect(r.status, `at = now - ${nowSec() - at}s`).toBe(401);
    expect(r.body["error"]).toBe("session_lifetime_exceeded");
    expect(r.body["reason"]).toBe("absolute_lifetime_exceeded");
  }
});

test("a refresh token without an authentication time, or from the future, is refused (not guessed)", async () => {
  const email = `life.bad.${stamp}@acme.e2e.test`;
  const none = await refreshWith(await newClient(), mintRefresh(email, { at: null }));
  expect([none.status, none.body["error"], none.body["reason"]]).toEqual([401, "session_lifetime_exceeded", "missing_auth_time"]);
  const fut = await refreshWith(await newClient(), mintRefresh(email, { at: nowSec() + 3600 }));
  expect([fut.status, fut.body["error"], fut.body["reason"]]).toEqual([401, "session_lifetime_exceeded", "future_auth_time"]);
});

test("the last seconds: a rotation just inside the deadline works but is capped at it; at the deadline second it is refused", async () => {
  const u = await user("edge");
  const at = nowSec() - ABS + 15; // 15 seconds of the session left
  const deadline = at + ABS;
  const issuedAt = decode(await cookieValue(u.client, "trico_refresh")).iat; // never earlier than the account's session cut-off
  // sat: the lineage's authentication time for the Go cut-off. A real lineage never signs in before its account's
  // cut-off (sat = max(sign-in, sessions_valid_after)); this fabricated one is aged by `at` only, so it carries the
  // cut-off-compliant sat explicitly (without it, sat = at would precede this new account's cut-off and be voided).
  const tok = mintRefresh(u.email, { at, iat: issuedAt, exp: deadline, sat: issuedAt });
  await register(tok, u.email);
  const c = await newClient();
  const r = await c.post("/api/auth/refresh", { headers: { Cookie: `trico_refresh=${tok}` }, data: {} });
  expect(r.status(), await r.text()).toBe(200);
  const refreshed = setCookies(r, "trico_refresh")!;
  const accessTok = setCookies(r, "trico_session")!;
  const p = decode(refreshed);
  expect(p.at, "the original authentication time survives").toBe(at);
  expect(p.sat, "the lineage's sat survives rotation unchanged (Go contract F3)").toBe(issuedAt);
  expect(decode(accessTok).sat, "the new access token carries the same lineage sat").toBe(issuedAt);
  expect(p.exp, "the new refresh token ends at the deadline, not 7 days from now").toBe(deadline);
  expect(decode(accessTok).exp, "the access token cannot outlive the deadline").toBeLessThanOrEqual(deadline);

  // Wait for the deadline second itself: the token is still unexpired (exp == now) but the session is over.
  while (nowSec() < deadline) await sleep(100);
  const late = await refreshWith(await newClient(), refreshed);
  expect(late.status).toBe(401);
  expect(late.body["error"], "refused by the lifetime rule (not merely by token expiry) at the deadline second").toBe("session_lifetime_exceeded");
  await u.admin.delete(`/api/auth/users/${u.id}`);
});

test("invalid, tampered, replayed tokens and a missing cookie are all refused", async () => {
  const none = await (await newClient()).post("/api/auth/refresh", { data: {} });
  expect([none.status(), (await none.json()).error]).toEqual([401, "no_refresh_token"]);
  expect((await refreshWith(await newClient(), "not-a-token")).body["error"]).toBe("invalid_refresh_token");

  const u = await user("replay");
  const t = await cookieValue(u.client, "trico_refresh");
  const tampered = `${t.split(".")[0]}.${t.split(".")[1].slice(0, -3)}AAA`;
  expect((await refreshWith(await newClient(), tampered)).body["error"]).toBe("invalid_refresh_token");
  expect((await u.client.post("/api/auth/refresh", { data: {} })).status(), "first use rotates").toBe(200);
  const replay = await refreshWith(await newClient(), t);
  expect([replay.status, replay.body["error"]]).toEqual([401, "refresh_token_expired"]);
  await u.admin.delete(`/api/auth/users/${u.id}`);
});

test("sign-out: the refresh token no longer rotates afterwards", async () => {
  const u = await user("out");
  const t = await cookieValue(u.client, "trico_refresh");
  expect((await u.client.post("/api/auth/logout", { data: {} })).status()).toBeLessThan(300);
  const r = await refreshWith(await newClient(), t);
  expect([r.status, r.body["error"]]).toEqual([401, "refresh_token_expired"]);
  await u.admin.delete(`/api/auth/users/${u.id}`);
});

test("S11: a revocation recorded in Redis by another instance is honoured by this one", async () => {
  const u = await user("rev");
  expect((await u.client.get("/api/auth/me")).status(), "baseline").toBe(200);
  const jti = decode(await cookieValue(u.client, "trico_session")).jti as string;
  // This instance never saw a sign-out for this jti, so its in-process list is empty: only Redis can say no.
  await redis(["SET", `jti:rev:${jti}`, "1", "EX", 900]);
  const after = await u.client.get("/api/auth/me");
  expect(after.status(), "the access token revoked via Redis must be refused").toBe(401);
  await u.admin.delete(`/api/auth/users/${u.id}`);
});

test("refresh refusals are rate limited per client address, and an honest client elsewhere is unaffected", async () => {
  const noisy = `203.0.113.${100 + Math.floor(Math.random() * 100)}`;
  const statuses: number[] = [];
  let retryAfter: string | undefined;
  for (let i = 0; i < 40; i++) {
    const r = await (await newClient()).post("/api/auth/refresh", { headers: { Cookie: "trico_refresh=junk", "cf-connecting-ip": noisy, "x-cloudflare-secret": EDGE_SECRET }, data: {} });
    statuses.push(r.status());
    if (r.status() === 429) retryAfter ??= r.headers()["retry-after"];
  }
  expect(statuses.slice(0, 20).every((s) => s === 401), `early attempts: ${statuses.slice(0, 20)}`).toBe(true);
  expect(statuses.includes(429), `no 429 in ${statuses}`).toBe(true);
  expect(Number(retryAfter)).toBeGreaterThan(0);

  const other = await (await newClient()).post("/api/auth/refresh", { headers: { Cookie: "trico_refresh=junk", "cf-connecting-ip": "198.51.100.7", "x-cloudflare-secret": EDGE_SECRET }, data: {} });
  expect(other.status(), "a different address is not throttled").toBe(401);
  const u = await user("rl");
  expect((await u.client.post("/api/auth/refresh", { data: {} })).status(), "an honest rotation is not throttled").toBe(200);
  await u.admin.delete(`/api/auth/users/${u.id}`);
});

test("a refresh cookie left at the old path by an earlier build cannot shadow the new one", async () => {
  const email = `life.legacy.${stamp}@acme.e2e.test`;
  const admin = await adminClient();
  const created = await createSettledUser(admin, { name: "Legacy cookie", email, role: "VIEWER", password: NEW_PW });
  // A browser that still holds an at-less refresh token at the old path /api/auth/refresh, then signs in again.
  const old = mintRefresh(email, { at: null });
  const c = await request.newContext({
    baseURL: BASE, extraHTTPHeaders: { Origin: BASE },
    storageState: { origins: [], cookies: [{ name: "trico_refresh", value: old, domain: new URL(BASE).hostname, path: "/api/auth/refresh", expires: -1, httpOnly: true, secure: false, sameSite: "Strict" }] },
  });
  expect((await login(c, email, NEW_PW)).status).toBe(200);
  const jar = (await c.storageState()).cookies.filter((k) => k.name === "trico_refresh");
  expect(jar.map((k) => k.path), "the old-path cookie must be cleared by sign-in").toEqual(["/api/auth"]);
  expect((await c.post("/api/auth/refresh", { data: {} })).status(), "refresh uses the new token").toBe(200);
  await admin.delete(`/api/auth/users/${created.id}`);
});
