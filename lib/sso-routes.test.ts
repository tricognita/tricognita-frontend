// Route-handler tests for single sign-on. The real handlers, identity client, limiter and sign-in function run; the Go
// API (fetch), session signing, token store, audit and telemetry sinks are replaced. Synthetic data only.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const nodeRequire = createRequire(join(process.cwd(), "package.json"));
const serverOnly = nodeRequire.resolve("server-only");
nodeRequire.cache[serverOnly] = { id: serverOnly, filename: serverOnly, loaded: true, exports: {}, children: [], paths: [] } as unknown as NodeModule;

process.env.SENTINEL_JIT_SECRET ??= "x".repeat(48);
process.env.SESSION_SECRET ??= "s".repeat(48);
process.env.BOOTSTRAP_RESET_TOKEN ??= "b".repeat(32);
process.env.DEMO_ADMIN_PASSWORD ??= "d".repeat(16);
process.env.SENTINEL_API_URL = "http://go.test";
process.env.INTERNAL_SERVICE_KEY = "synthetic-internal-key-for-tests";

const st = {
  audits: [] as string[],
  auditRefuses: false,
  stored: 0,
  signed: [] as unknown[][],
  session: null as null | Record<string, unknown>,
  go: [] as Array<{ url: string; method: string; headers: Record<string, string>; body: Record<string, unknown> }>,
  answer: { status: 200, body: {} as unknown },
  logs: [] as string[],
};

mock.module("@/lib/auth", { namedExports: {
  verifySession: async () => st.session ?? { sat: 1700000000, jti: "jti-new" },
  signSession: async (...a: unknown[]) => { st.signed.push(a); return "ACCESS"; },
  signRefreshToken: async () => "REFRESH",
  sessionCookieName: () => "session", sessionCookieOptions: () => "Path=/; HttpOnly", refreshCookieName: () => "refresh", refreshCookieOptions: () => "Path=/api/auth; HttpOnly",
  REFRESH_COOKIE_PATH: "/api/auth", LEGACY_REFRESH_COOKIE_PATH: "/api/auth/refresh",
} });
mock.module("@/lib/users", { namedExports: { verifyPassword: async () => null, touchLogin: async () => {} } });
mock.module("@/lib/datasets", { namedExports: { recordEvent: async () => {} } });
mock.module("@/lib/token-store", { namedExports: { storeRefreshToken: async () => { st.stored++; }, recordSecurityEvent: async () => {}, revocationFailClosed: () => false } });
mock.module("@/lib/server-audit", { namedExports: {
  auditOwnCredentialEvent: async (_s: unknown, a: string) => {
    st.audits.push(a);
    return st.auditRefuses ? Response.json({ error: "audit_unavailable" }, { status: 503 }) : null;
  },
} });
mock.module("next/headers", { namedExports: { cookies: async () => ({ get: () => ({ value: "cookie" }) }) } });
mock.module("@/lib/jit-token", { namedExports: { getJitToken: async () => "JIT", isJitSessionUnavailable: () => false } });

globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
  st.go.push({ url: String(url), method: init.method ?? "GET", headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : {} });
  return new Response(JSON.stringify(st.answer.body), { status: st.answer.status, headers: { "Content-Type": "application/json" } });
}) as typeof fetch;
for (const level of ["log", "warn", "error", "info"] as const) console[level] = (...a: unknown[]) => { st.logs.push(a.map(String).join(" ")); };

const identity = { email: "u@a.test", role: "VIEWER", tenant_id: "t-a", name: "U", must_reset: false, mfa_enabled: false, mfa_verified: false, mfa_enrol_required: false, sessions_valid_after: 0 };
const CODE = "idp-code-value-123";
const STATE = "state-value-456";
const B = "b".repeat(43);
const hash = (v: string) => createHash("sha256").update(v).digest("base64url");

async function reset(answer: { status: number; body: unknown } = { status: 200, body: identity }) {
  Object.assign(st, { audits: [], auditRefuses: false, stored: 0, signed: [], session: null, go: [], answer, logs: [] });
  process.env.IDENTITY_SOURCE = "postgres";
  (await import("./rate-limit"))._resetMemoryBuckets();
}
const post = (path: string, body: unknown, cookie = "") => new Request(`http://localhost${path}`, {
  method: "POST", headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body),
});
const start = async (organisation: string) => (await import("../app/api/auth/sso/start/route")).POST(post("/api/auth/sso/start", { organisation }));
const callback = async (query: string, cookie = `sso_binding=${B}`) =>
  (await import("../app/api/auth/sso/callback/route")).GET(new Request(`http://localhost/api/auth/sso/callback${query}`, { headers: cookie ? { cookie } : {} }));
const mfa = async (mfaCode: string, cookie = `sso_mfa=CONT.${B}`) => (await import("../app/api/auth/sso/mfa/route")).POST(post("/api/auth/sso/mfa", { mfaCode }, cookie));
const good = `?code=${CODE}&state=${STATE}`;
const cookie = (r: Response, name: string) => r.headers.getSetCookie().find((c) => c.startsWith(`${name}=`)) ?? "";
const noSession = (r: Response) => {
  assert.equal(cookie(r, "session"), "");
  assert.equal(cookie(r, "refresh").includes("REFRESH"), false);
  assert.equal(st.stored, 0);
};

// ─── start ───────────────────────────────────────────────────────────────────

test("start: the organisation name is sent with the hash of a fresh HttpOnly binding cookie", async () => {
  await reset({ status: 200, body: { authorize_url: "https://idp.test/authorize?state=s", state: "s" } });
  const r = await start(" Acme-Co ");
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { authorize_url: "https://idp.test/authorize?state=s" });
  const c = cookie(r, "sso_binding");
  for (const flag of ["HttpOnly", "SameSite=Lax", "Path=/api/auth/sso", "Max-Age=600"]) assert.ok(c.includes(flag), `${flag}: ${c}`);
  assert.ok(!c.includes("Secure"));
  const value = c.split(";")[0].split("=")[1];
  assert.equal(st.go[0].url, "http://go.test/api/internal/sso/start");
  assert.equal(st.go[0].headers.Authorization, "Internal synthetic-internal-key-for-tests");
  assert.deepEqual(st.go[0].body, { tenant: "acme-co", binding: hash(value) });
  const second = cookie(await start("acme"), "sso_binding").split(";")[0].split("=")[1];
  assert.notEqual(second, value);
});

test("start: the binding cookie is Secure in production", async () => {
  await reset({ status: 200, body: { authorize_url: "https://idp.test/a", state: "s" } });
  const env = process.env as Record<string, string | undefined>;
  const was = env.NODE_ENV;
  env.NODE_ENV = "production";
  try {
    assert.ok(cookie(await start("acme"), "sso_binding").includes("; Secure"));
  } finally {
    env.NODE_ENV = was;
  }
});

test("start: an authorize URL that is not https is never returned", async () => {
  for (const authorize_url of ["http://idp.test/a", "javascript:alert(1)", "/relative", ""]) {
    await reset({ status: 200, body: { authorize_url, state: "s" } });
    const r = await start("acme");
    assert.equal(r.status, 503, authorize_url);
    assert.equal(cookie(r, "sso_binding"), "");
  }
});

test("start: upstream refusals become fixed codes; legacy identity mode looks like an unknown organisation", async () => {
  for (const [status, want, code] of [[404, 404, "sso_not_found"], [503, 503, "sso_unavailable"], [400, 503, "sso_unavailable"]] as const) {
    await reset({ status, body: { error: "upstream text" } });
    const r = await start("acme");
    assert.equal(r.status, want);
    assert.deepEqual(await r.json(), { error: code });
  }
  await reset();
  delete process.env.IDENTITY_SOURCE;
  const r = await start("acme");
  assert.equal(r.status, 404);
  assert.deepEqual(await r.json(), { error: "sso_not_found" });
  assert.equal(st.go.length, 0);
});

test("start: an email address is refused and nothing from it is sent on", async () => {
  await reset();
  for (const typed of ["someone@example.com", "@example.com", "a@"]) {
    const r = await start(typed);
    assert.equal(r.status, 400, typed);
    assert.deepEqual(await r.json(), { error: "organisation_name_only" });
    assert.equal(r.headers.getSetCookie().length, 0);
  }
  assert.equal(st.go.length, 0);
  assert.ok(!st.logs.join().includes("example.com"));
});

// ─── callback ────────────────────────────────────────────────────────────────

test("callback: signs in through the shared sign-in function and redirects to a fixed path", async () => {
  await reset({ status: 200, body: { ...identity, sessions_valid_after: 5 } });
  const r = await callback(`${good}&iss=https%3A%2F%2Fidp.test&next=https%3A%2F%2Fevil.test&returnTo=//evil.test`);
  assert.equal(r.status, 303);
  assert.equal(r.headers.get("location"), "/dashboard");
  assert.equal(r.headers.get("referrer-policy"), "no-referrer");
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.ok(cookie(r, "session").startsWith("session=ACCESS"));
  assert.ok(cookie(r, "refresh").startsWith("refresh=REFRESH") || r.headers.getSetCookie().some((c) => c.startsWith("refresh=REFRESH")));
  assert.ok(cookie(r, "sso_binding").includes("Max-Age=0"));
  assert.deepEqual(st.audits, ["auth.login"]);
  assert.equal(st.stored, 1);
  assert.deepEqual(st.go[0].body, { state: STATE, code: CODE, binding: hash(B), iss: "https://idp.test" });
});

test("callback: no audit record, no session", async () => {
  await reset();
  st.auditRefuses = true;
  const r = await callback(good);
  assert.equal(r.headers.get("location"), "/login?sso=unavailable");
  noSession(r);
});

test("callback: every failure goes to /login with a fixed code, clears the binding and issues no session", async () => {
  const cases: Array<[string, string, string, { status: number; body: unknown }?]> = [
    [good, "", "expired"],
    ["?error=access_denied&error_description=upstream+text&state=s", `sso_binding=${B}`, "cancelled"],
    ["?state=s", `sso_binding=${B}`, "failed"],
    [`?code=${"c".repeat(9000)}&state=s`, `sso_binding=${B}`, "failed"],
    [good, `sso_binding=${B}`, "failed", { status: 401, body: { error: "sso_failed" } }],
    [good, `sso_binding=${B}`, "unavailable", { status: 503, body: { error: "sso_unavailable" } }],
    [good, `sso_binding=${B}`, "unavailable", { status: 500, body: { error: "<script>" } }],
  ];
  for (const [query, jar, code, answer] of cases) {
    await reset(answer);
    const r = await callback(query, jar);
    assert.equal(r.status, 303);
    assert.equal(r.headers.get("location"), `/login?sso=${code}`, query.slice(0, 60));
    assert.ok(cookie(r, "sso_binding").includes("Max-Age=0"));
    noSession(r);
  }
});

test("callback: legacy identity mode never reaches Go", async () => {
  await reset();
  delete process.env.IDENTITY_SOURCE;
  const r = await callback(good);
  assert.equal(r.headers.get("location"), "/login?sso=failed");
  assert.equal(st.go.length, 0);
});

test("callback: neither code nor state reaches a log, a redirect or a response body", async () => {
  for (const answer of [{ status: 200, body: identity }, { status: 401, body: {} }, { status: 500, body: {} }, { status: 200, body: "nonsense" }]) {
    await reset(answer);
    const r = await callback(good);
    const seen = [r.headers.get("location"), await r.text(), ...st.logs].join("\n");
    assert.ok(!seen.includes(CODE) && !seen.includes(STATE), seen);
  }
});

// ─── second factor ───────────────────────────────────────────────────────────

test("mfa: the continuation stays in an HttpOnly cookie, and finishing it creates the session", async () => {
  await reset({ status: 200, body: { mfa_required: true, continuation: "CONT" } });
  const first = await callback(good);
  assert.equal(first.headers.get("location"), "/login?sso=mfa");
  const c = cookie(first, "sso_mfa");
  for (const flag of [`sso_mfa=CONT.${B}`, "HttpOnly", "SameSite=Strict", "Path=/api/auth/sso", "Max-Age=300"]) assert.ok(c.includes(flag), `${flag}: ${c}`);
  assert.ok(cookie(first, "sso_binding").includes("Max-Age=0"));
  noSession(first);

  await reset({ status: 200, body: { ...identity, mfa_enabled: true, mfa_verified: true } });
  const r = await mfa("123456");
  assert.equal(r.status, 200);
  assert.ok(!JSON.stringify(await r.json()).includes("CONT"));
  assert.deepEqual(st.go[0].body, { continuation: "CONT", binding: hash(B), mfa_code: "123456" });
  assert.ok(cookie(r, "session").startsWith("session=ACCESS"));
  assert.ok(cookie(r, "sso_mfa").includes("Max-Age=0"));
  assert.equal(st.signed[0][5], true); // mfaVerified
  assert.deepEqual(st.audits, ["auth.login"]);
});

test("mfa: a refused code, an outage or a missing cookie means starting again", async () => {
  for (const [status, body, want, code] of [
    [401, { error: "invalid_mfa_code" }, 401, "sso_invalid_mfa_code"],
    [401, { error: "sso_failed" }, 401, "sso_failed"],
    [503, { error: "mfa_unavailable" }, 503, "sso_unavailable"],
  ] as const) {
    await reset({ status, body });
    const r = await mfa("000000");
    assert.equal(r.status, want);
    assert.deepEqual(await r.json(), { error: code });
    assert.ok(cookie(r, "sso_mfa").includes("Max-Age=0"));
    noSession(r);
  }
  await reset();
  const r = await mfa("123456", "");
  assert.deepEqual([r.status, (await r.json()).error], [401, "sso_expired"]);
  assert.equal(st.go.length, 0);
});

test("mfa: something that is not a six digit code does not use up the attempt", async () => {
  await reset();
  const r = await mfa("12ab");
  assert.equal(r.status, 400);
  assert.equal(r.headers.getSetCookie().length, 0);
  assert.equal(st.go.length, 0);
});

test("mfa: no audit record, no session", async () => {
  await reset();
  st.auditRefuses = true;
  const r = await mfa("123456");
  assert.equal(r.status, 503);
  noSession(r);
});

// ─── limits ──────────────────────────────────────────────────────────────────

test("start, callback and mfa are each rate limited per address", async () => {
  const limited = async (call: () => Promise<Response>, is: (r: Response) => boolean) => {
    for (let i = 0; i < 400; i++) if (is(await call())) return true;
    return false;
  };
  await reset({ status: 404, body: {} });
  assert.ok(await limited(() => start("acme"), (r) => r.status === 429 && Number(r.headers.get("retry-after")) > 0));
  await reset({ status: 401, body: {} });
  assert.ok(await limited(() => callback(good), (r) => r.headers.get("location") === "/login?sso=rate_limited"));
  await reset({ status: 401, body: {} });
  assert.ok(await limited(() => mfa("000000"), (r) => r.status === 429));
});

// ─── configuration proxy ─────────────────────────────────────────────────────

const config = async (method: "GET" | "PUT" | "PATCH" | "DELETE", body?: string) => {
  const route = await import("../app/api/sso/config/route");
  return route[method](new Request("http://localhost/api/sso/config", { method, body }));
};
const admin = { email: "a@a.test", role: "ADMIN", tenantId: "t-a", mfa: true };

test("config: an organisation admin is proxied to Go with their own token", async () => {
  for (const [method, body] of [["GET"], ["PUT", '{"issuer":"https://idp.test"}'], ["PATCH", '{"sso_only":true}'], ["DELETE"]] as const) {
    await reset({ status: 200, body: { configured: false, redirect_uri: "https://app.test/cb" } });
    st.session = admin;
    const res = await config(method, body);
    assert.equal(res.status, 200);
    // The name members type at sign-in: the caller's own organisation, never one the API or the browser names.
    assert.equal((await res.json()).organisation, "t-a");
    assert.equal(st.go[0].url, "http://go.test/api/sso/config");
    assert.equal(st.go[0].method, method);
    assert.equal(st.go[0].headers.Authorization, "Bearer JIT");
  }
});

test("config: anyone else, and the platform organisation, is refused without a call to Go", async () => {
  const { PLATFORM_TENANT } = await import("./tenant-assign");
  for (const [session, status, code] of [
    [{ ...admin, role: "SECOPS" }, 403, "organisation_admin_only"],
    [{ ...admin, tenantId: PLATFORM_TENANT }, 403, "sso_not_available_for_platform"],
  ] as const) {
    for (const method of ["GET", "PUT", "PATCH", "DELETE"] as const) {
      await reset();
      st.session = session;
      const r = await config(method, method === "PUT" || method === "PATCH" ? "{}" : undefined);
      assert.deepEqual([r.status, (await r.json()).error], [status, code]);
      assert.equal(st.go.length, 0);
    }
  }
});

test("config: Go's refusal code reaches the browser", async () => {
  await reset({ status: 400, body: { error: "invalid_domains" } });
  st.session = admin;
  const r = await config("PUT", "{}");
  assert.deepEqual([r.status, (await r.json()).error], [400, "invalid_domains"]);
});

// ─── reset a user's link ─────────────────────────────────────────────────────

const unlink = async (userId: string) =>
  (await import("../app/api/sso/links/[userId]/route")).DELETE(new Request("http://localhost/api/sso/links/x", { method: "DELETE" }), { params: Promise.resolve({ userId }) });

test("unlink: an administrator's request reaches Go for that user only", async () => {
  await reset({ status: 200, body: {} });
  st.session = admin;
  const r = await unlink("4f9c1d2e-0000-4000-8000-000000000001");
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
  assert.equal(st.go[0].url, "http://go.test/api/sso/links/4f9c1d2e-0000-4000-8000-000000000001");
  assert.equal(st.go[0].method, "DELETE");
  assert.equal(st.go[0].headers.Authorization, "Bearer JIT");
});

test("unlink: a malformed id, a non-administrator or legacy identity mode never reaches Go", async () => {
  for (const id of ["", ".", "..", "a/b", "a%2Fb", "a?x=1", "a b", "x".repeat(65)]) {
    await reset();
    st.session = admin;
    assert.equal((await unlink(id)).status, 400, id);
    assert.equal(st.go.length, 0);
  }
  await reset();
  st.session = { ...admin, role: "SECOPS" };
  assert.equal((await unlink("u1")).status, 403);
  await reset();
  st.session = admin;
  delete process.env.IDENTITY_SOURCE;
  assert.equal((await unlink("u1")).status, 404);
  assert.equal(st.go.length, 0);
});

test("unlink: an unknown user stays 404", async () => {
  await reset({ status: 404, body: { error: "user_not_found" } });
  st.session = admin;
  assert.equal((await unlink("u1")).status, 404);
});

// ─── one way to a session ────────────────────────────────────────────────────

test("password sign-in and SSO create sessions through the same function, and nothing else in them signs one", () => {
  const root = join(__dirname, "..", "app/api/auth");
  const files = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? files(join(d, n)) : [join(d, n)]));
  for (const f of [join(root, "login/route.ts"), ...files(join(root, "sso"))]) {
    const src = readFileSync(f, "utf8");
    assert.ok(!/signSession|signRefreshToken/.test(src), f);
    if (!f.includes(join("sso", "start"))) assert.match(src, /establishSession\(/, f);
  }
});
