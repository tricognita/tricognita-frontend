import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { NEW_PW } from "../support/env";
import { newClient, login, createSettledUser, cookieValue, refreshWith } from "../support/api";

// S4: production policy is FAIL CLOSED (REVOCATION_FAIL_CLOSED=true; the disposable stack sets it). This spec takes
// the Upstash-compatible gateway away from the running BFF and checks what users and the server actually do:
//   * hung database (container paused)  -> bounded timeouts, then 503 (never 200, never a fake sign-out 401)
//   * refused connection (stopped)      -> 503 quickly
//   * recovery                          -> the SAME session and the SAME refresh token work again (nothing was burned)
// LOCAL evidence: a local Redis behind serverless-redis-http, NOT Upstash (real latency, replicas, quotas and TLS
// are HOSTED-UNTESTED). Runs late in the suite and restores the gateway whatever happens.
const RURL = process.env["E2E_REDIS_REST_URL"] ?? "";
test.skip(!RURL, "needs the Redis-backed stack");
test.describe.configure({ mode: "serial" });
test.setTimeout(150_000);

const port = RURL.match(/:(\d+)\/?$/)?.[1] ?? "";
const gateway = `e2e-redis-${port}-rest`;
const docker = (...a: string[]) => execFileSync("docker", a, { encoding: "utf8" });
const stamp = Date.now();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function gatewayAnswers(): Promise<boolean> {
  try {
    const r = await fetch(RURL, { method: "POST", headers: { Authorization: `Bearer ${process.env["E2E_REDIS_REST_TOKEN"]}`, "Content-Type": "application/json" }, body: JSON.stringify(["PING"]), signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch { return false; }
}
async function restore() {
  try { docker("unpause", gateway); } catch { /* not paused */ }
  try { docker("start", gateway); } catch { /* running */ }
  for (let i = 0; i < 40 && !(await gatewayAnswers()); i++) await sleep(500);
}
async function timed<T>(f: () => Promise<T>): Promise<{ v: T; ms: number }> {
  const t = Date.now();
  const v = await f();
  return { v, ms: Date.now() - t };
}
async function signedInUser(tag: string) {
  const admin = await newClient();
  expect((await login(admin, PERSONAS.adminA.email, PERSONA_PW)).status).toBe(200);
  const email = `outage.${tag}.${stamp}@acme.e2e.test`;
  const u = await createSettledUser(admin, { name: `Outage ${tag}`, email, role: "VIEWER", password: NEW_PW });
  return { admin, email, ...u };
}

test.afterAll(restore);

test("hung database: every authenticated call, refresh and sign-in answer 503 within a bound; recovery needs nothing from the user", async () => {
  const u = await signedInUser("hung");
  const token = await cookieValue(u.client, "trico_refresh");
  expect((await u.client.get("/api/auth/me")).status(), "baseline").toBe(200);

  docker("pause", gateway);
  try {
    // 1. An authenticated request: the revocation list cannot be asked, so nothing is let through.
    const me = await timed(() => u.client.get("/api/auth/me"));
    const meBody = await me.v.json().catch(() => ({}));
    expect([me.v.status(), meBody.error], `me during outage (${me.ms} ms)`).toEqual([503, "revocation_unavailable"]);
    expect(me.v.headers()["retry-after"]).toBeTruthy();
    expect(me.ms, "bounded by the client timeout (1.5 s x 2 attempts + backoff), not the platform limit").toBeLessThan(15_000);

    // 2. Refresh: not 'expired', not 'invalid'; the token is untouched.
    const c = await newClient();
    const ref = await timed(() => refreshWith(c, token));
    expect([ref.v.status, ref.v.body["error"]], `refresh during outage (${ref.ms} ms)`).toEqual([503, "refresh_unavailable"]);
    expect(ref.ms).toBeLessThan(30_000);

    // 3. Sign-in: refused with no cookies, because its refresh token could not be registered.
    const fresh = await newClient();
    const lg = await timed(() => login(fresh, u.email, NEW_PW));
    expect([lg.v.status, lg.v.body["error"]], `sign-in during outage (${lg.ms} ms)`).toEqual([503, "session_store_unavailable"]);
    const jar = await fresh.storageState();
    expect(jar.cookies.filter((k) => k.name === "trico_session" || k.name === "trico_refresh"), "no session issued").toEqual([]);
    expect(lg.ms).toBeLessThan(60_000);
  } finally {
    docker("unpause", gateway);
  }
  for (let i = 0; i < 20 && !(await gatewayAnswers()); i++) await sleep(250);

  // Recovery: same cookie, same refresh token.
  expect((await u.client.get("/api/auth/me")).status(), "the same session works again").toBe(200);
  const back = await refreshWith(await newClient(), token);
  expect(back.status, "the refresh token was not burned by the outage").toBe(200);
  await u.admin.delete(`/api/auth/users/${u.id}`);
});

test("refused connection: 503 quickly, then recovery", async () => {
  const u = await signedInUser("down");
  expect((await u.client.get("/api/auth/me")).status(), "baseline").toBe(200);
  docker("stop", gateway);
  try {
    const me = await timed(() => u.client.get("/api/auth/me"));
    expect([me.v.status(), (await me.v.json().catch(() => ({}))).error], `me with connection refused (${me.ms} ms)`).toEqual([503, "revocation_unavailable"]);
    expect(me.ms).toBeLessThan(8_000);
    const dash = await u.client.get("/dashboard/overview", { maxRedirects: 0 });
    expect(dash.status(), "dashboard pages also answer 503, not a redirect to sign-in").toBe(503);
  } finally {
    docker("start", gateway);
  }
  for (let i = 0; i < 40 && !(await gatewayAnswers()); i++) await sleep(500);
  expect((await u.client.get("/api/auth/me")).status(), "recovered").toBe(200);
  await u.admin.delete(`/api/auth/users/${u.id}`);
});
