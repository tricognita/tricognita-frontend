import { test, expect } from "@playwright/test";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { NEW_PW } from "../support/env";
import { newClient, login, post, get, enrolMfa, createSettledUser, cookieValue, refreshWith } from "../support/api";

// INDEPENDENT REVIEW PROBES (real Go + Postgres + Redis). Two questions:
//  1. After a session is voided (demotion, deactivation, password reset), can the STALE cookie still drive the
//     BFF identity routes that talk to Go with the service key instead of a per-request JIT token?
//  2. Does a refresh token survive N concurrent refreshes (rotation must be single-use)?
const stamp = Date.now();
test.skip(!process.env["E2E_REDIS_REST_URL"], "needs the Redis-backed stack");

async function adminClient() {
  const a = await newClient();
  expect((await login(a, PERSONAS.adminA.email, PERSONA_PW)).status).toBe(200);
  return a;
}

const STALE_PROBES: Array<[string, (c: Awaited<ReturnType<typeof newClient>>) => Promise<number>]> = [
  ["GET /api/auth/users (admin list, service-key path)", async (c) => (await c.get("/api/auth/users")).status()],
  ["GET /api/auth/me", async (c) => (await c.get("/api/auth/me")).status()],
  ["GET /api/auth/account", async (c) => (await c.get("/api/auth/account")).status()],
  ["GET /api/controls (JIT path to Go)", async (c) => (await c.get("/api/controls")).status()],
];

const EVENTS: Array<[string, (admin: Awaited<ReturnType<typeof newClient>>, id: string) => Promise<void>]> = [
  ["demotion", async (a, id) => { expect((await a.put(`/api/auth/users/${id}`, { data: { role: "VIEWER" } })).status()).toBe(200); }],
  ["deactivation", async (a, id) => { expect((await a.put(`/api/auth/users/${id}`, { data: { status: "deactivated" } })).status()).toBe(200); }],
  ["administrator password reset", async (a, id) => { expect((await post(a, "/api/auth/admin-reset-password", { userId: id, tempPassword: `Tmp!${stamp}Zz9aa-y` })).status).toBe(200); }],
];

for (const [name, run] of EVENTS) {
  test(`stale ADMIN cookie after ${name}: every identity and data route refuses it`, async () => {
    const admin = await adminClient();
    const email = `stale.${name.replace(/\W+/g, "")}.${stamp}@acme.e2e.test`;
    const u = await createSettledUser(admin, { name: `Stale ${stamp}`, email, role: "ADMIN", password: NEW_PW });
    const secret = await enrolMfa(u.client);
    expect((await login(u.client, email, NEW_PW, secret)).status).toBe(200);
    expect((await get(u.client, "/api/auth/users")).status, "baseline: the ADMIN can list users").toBe(200);
    const stale = await newClient();
    expect((await login(stale, email, NEW_PW, secret)).status).toBe(200);
    await run(admin, u.id);
    // The edge caches an account's liveness for up to 2 s (lib/session-live.ts): that is the documented bound.
    await new Promise((r) => setTimeout(r, 2300));
    const results: string[] = [];
    for (const [label, probe] of STALE_PROBES) {
      const s = await probe(stale);
      if (s === 200) results.push(`${label} -> ${s} (STALE SESSION STILL WORKS)`);
    }
    await admin.delete(`/api/auth/users/${u.id}`);
    expect(results, results.join("\n")).toEqual([]);
  });
}

test("one refresh token, 12 concurrent refreshes: exactly one may win", async () => {
  const admin = await adminClient();
  const email = `race.${stamp}@acme.e2e.test`;
  const u = await createSettledUser(admin, { name: `Race ${stamp}`, email, role: "VIEWER", password: NEW_PW });
  const t = await cookieValue(u.client, "trico_refresh");
  const rs = await Promise.all(Array.from({ length: 12 }, () => newClient().then((c) => refreshWith(c, t))));
  const wins = rs.filter((r) => r.status === 200).length;
  await admin.delete(`/api/auth/users/${u.id}`);
  expect(wins, `statuses: ${rs.map((r) => r.status).join(",")}`).toBe(1);
});

test.describe("refresh is public at the edge but is not a CSRF surface", () => {
  test("no Origin and a foreign Origin are refused before the route runs; only the allow-listed Origin reaches it", async () => {
    const { request } = await import("@playwright/test");
    const base = process.env["E2E_BASE_URL"]!;
    const bare = await request.newContext({ baseURL: base }); // no Origin header
    const noOrigin = await bare.post("/api/auth/refresh", { data: {}, headers: { Cookie: "trico_refresh=x" } });
    expect(noOrigin.status()).toBe(403);
    expect(((await noOrigin.json()) as { error?: string }).error).toBe("bad_origin");
    const foreign = await bare.post("/api/auth/refresh", { data: {}, headers: { Origin: "https://evil.example", Cookie: "trico_refresh=x" } });
    expect(foreign.status()).toBe(403);
    const ok = await bare.post("/api/auth/refresh", { data: {}, headers: { Origin: base, Cookie: "trico_refresh=x" } });
    expect(ok.status(), "allow-listed Origin reaches the route, which rejects the bogus token itself").toBe(401);
    await bare.dispose();
  });

  test("login sets both cookies HttpOnly with the intended paths and SameSite; sign-out clears both paths", async () => {
    const admin = await adminClient();
    const email = `flags.${stamp}@acme.e2e.test`;
    const u = await createSettledUser(admin, { name: `Flags ${stamp}`, email, role: "VIEWER", password: NEW_PW });
    const c = await newClient();
    const r = await c.post("/api/auth/login", { data: { email, password: NEW_PW } });
    const set = r.headersArray().filter((h) => h.name.toLowerCase() === "set-cookie").map((h) => h.value);
    const sess = set.find((x) => x.startsWith("trico_session="))!;
    const ref = set.find((x) => x.startsWith("trico_refresh="))!;
    expect(sess).toMatch(/HttpOnly/); expect(sess).toMatch(/Path=\/;/); expect(sess).toMatch(/SameSite=Lax/);
    expect(ref).toMatch(/HttpOnly/); expect(ref).toMatch(/Path=\/api\/auth;/); expect(ref).toMatch(/SameSite=Strict/);
    const out = await c.post("/api/auth/logout", { data: {} });
    const cleared = out.headersArray().filter((h) => h.name.toLowerCase() === "set-cookie").map((h) => h.value);
    expect(cleared.filter((x) => /trico_refresh=;/.test(x)).map((x) => /Path=([^;]+)/.exec(x)![1]).sort()).toEqual(["/api/auth", "/api/auth/refresh"]);
    expect(cleared.some((x) => /trico_session=;/.test(x))).toBe(true);
    await admin.delete(`/api/auth/users/${u.id}`);
  });
});
