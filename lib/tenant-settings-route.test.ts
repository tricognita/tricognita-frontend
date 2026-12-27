// Unit and contract tests for /api/tenant/settings, authorization classification,
// tenant isolation (customer vs platform tenant), validation, and apiSource.getOrganisation.
// Uses node:test + --experimental-test-module-mocks (no real network or Go backend needed).
import { test, mock, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  apiRequiredRoles,
  isPlatformOnlyApi,
  requiresFreshLiveness,
  roleMayCallApi,
} from "./api-authz";
import { PLATFORM_TENANT } from "./tenant-assign";

type TestSession = {
  email: string;
  role: string;
  tenantId: string;
  jti: string;
  sat: number;
  mfa: boolean;
  exp: number;
} | null;

const state = {
  session: null as TestSession,
  mintedFor: [] as Array<Record<string, unknown>>,
};

mock.module("next/headers", {
  namedExports: {
    cookies: async () => ({ get: () => ({ value: "test-session-cookie" }) }),
  },
});

mock.module("@/lib/auth", {
  namedExports: {
    verifySession: async () => state.session,
    sessionCookieName: () => "sentinel_session",
    ROLES: ["ADMIN", "SECOPS", "AUDITOR", "VIEWER", "DESIGNER"],
  },
});

mock.module("@/lib/jit-secret", {
  namedExports: {
    GO_API: "http://go.test",
    secretOrError: () => ({ secret: "test-jit-secret-minimum-32-characters-long" }),
  },
});

mock.module("@/lib/jit-token", {
  namedExports: {
    getJitToken: async (claims: Record<string, unknown>) => {
      state.mintedFor.push(claims);
      return `jit-for-${String(claims.tenantId)}`;
    },
    isJitSessionUnavailable: () => false,
  },
});

const realFetch = globalThis.fetch;
const realIdentitySource = process.env.IDENTITY_SOURCE;
afterEach(() => {
  if (realIdentitySource === undefined) delete process.env.IDENTITY_SOURCE;
  else process.env.IDENTITY_SOURCE = realIdentitySource;
  globalThis.fetch = realFetch;
  state.session = null;
  state.mintedFor = [];
});

const CUSTOMER_TENANT = "11111111-2222-3333-4444-555555555555";
const OTHER_TENANT = "99999999-8888-7777-6666-555555555555";

const makeSession = (
  role: string,
  tenantId = CUSTOMER_TENANT,
  mfa = true,
): NonNullable<TestSession> => ({
  email: `${role.toLowerCase()}@tenant.test`,
  role,
  tenantId,
  jti: "jti-1",
  sat: 0,
  mfa,
  exp: Math.floor(Date.now() / 1000) + 600,
});

// ── 1. Authz boundary contract ───────────────────────────────────────────────

test("authz policy: /api/tenant/settings is ADMIN-only and NOT platform-only; /api/organizations remains platform-only", () => {
  for (const method of ["GET", "POST", "PATCH"]) {
    assert.deepEqual(apiRequiredRoles("/api/tenant/settings", method), ["ADMIN"]);
    assert.equal(roleMayCallApi("ADMIN", "/api/tenant/settings", method), true);
    assert.equal(roleMayCallApi("SECOPS", "/api/tenant/settings", method), false);
    assert.equal(roleMayCallApi("VIEWER", "/api/tenant/settings", method), false);
    assert.equal(roleMayCallApi("AUDITOR", "/api/tenant/settings", method), false);
    assert.equal(roleMayCallApi("DESIGNER", "/api/tenant/settings", method), false);
    assert.equal(roleMayCallApi(null, "/api/tenant/settings", method), false);
  }
  assert.equal(isPlatformOnlyApi("/api/tenant/settings"), false);
  assert.equal(requiresFreshLiveness("/api/tenant/settings", "GET"), true);

  // /api/organizations stays strictly platform-operator only.
  assert.deepEqual(apiRequiredRoles("/api/organizations", "GET"), ["ADMIN"]);
  assert.equal(isPlatformOnlyApi("/api/organizations"), true);
});

// ── 2. Handler RBAC & authentication ─────────────────────────────────────────

test("GET/POST/PATCH /api/tenant/settings: unauthenticated -> 401; SECOPS & VIEWER -> 403 without upstream call", async () => {
  const { GET, POST, PATCH } = await import("../app/api/tenant/settings/route");
  let upstreamCalls = 0;
  globalThis.fetch = (async () => {
    upstreamCalls++;
    return Response.json({});
  }) as typeof fetch;

  // Unauthenticated -> 401
  state.session = null;
  assert.equal((await GET(new Request("http://localhost/api/tenant/settings"))).status, 401);
  assert.equal(
    (await POST(new Request("http://localhost/api/tenant/settings", { method: "POST", body: JSON.stringify({ require_mfa: true }) }))).status,
    401,
  );
  assert.equal(
    (await PATCH(new Request("http://localhost/api/tenant/settings", { method: "PATCH", body: JSON.stringify({ require_mfa: true }) }))).status,
    401,
  );

  // SECOPS / VIEWER -> 403
  for (const role of ["SECOPS", "VIEWER", "AUDITOR"]) {
    state.session = makeSession(role, CUSTOMER_TENANT);
    assert.equal((await GET(new Request("http://localhost/api/tenant/settings"))).status, 403, `${role} GET`);
    assert.equal(
      (await POST(new Request("http://localhost/api/tenant/settings", { method: "POST", body: JSON.stringify({ require_mfa: true }) }))).status,
      403,
      `${role} POST`,
    );
    assert.equal(
      (await PATCH(new Request("http://localhost/api/tenant/settings", { method: "PATCH", body: JSON.stringify({ require_mfa: true }) }))).status,
      403,
      `${role} PATCH`,
    );
  }

  assert.equal(upstreamCalls, 0);
});

// ── 3. Customer vs platform tenant isolation & header forwarding ─────────────

test("customer ADMIN and platform ADMIN are strictly isolated to session.tenantId", async () => {
  process.env.IDENTITY_SOURCE = "postgres";
  const { GET, POST, PATCH } = await import("../app/api/tenant/settings/route");
  const seen: Array<{ url: string; method: string; headers: Headers; body?: string }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    return Response.json({
      tenant_id: state.session?.tenantId,
      slug: "acme",
      name: "Acme Corp",
      plan: "starter",
      status: "active",
      require_mfa: true,
    });
  }) as typeof fetch;

  // Customer ADMIN — even with hostile query/body tenant_id, URL & token use session.tenantId only.
  state.session = makeSession("ADMIN", CUSTOMER_TENANT);
  const getRes = await GET(
    new Request(`http://localhost/api/tenant/settings?tenantId=${OTHER_TENANT}`, {
      headers: { "X-Request-ID": "req-cust-1" },
    }),
  );
  assert.equal(getRes.status, 200);
  assert.equal(seen[0].url, `http://go.test/api/tenants/${CUSTOMER_TENANT}/settings`);
  assert.equal(seen[0].headers.get("authorization"), `Bearer jit-for-${CUSTOMER_TENANT}`);
  assert.equal(seen[0].headers.get("x-initiated-by"), "admin@tenant.test");
  assert.equal(seen[0].headers.get("x-request-id"), "req-cust-1");
  assert.equal(state.mintedFor[0].tenantId, CUSTOMER_TENANT);

  const postRes = await POST(
    new Request(`http://localhost/api/tenant/settings?tenant_id=${OTHER_TENANT}`, {
      method: "POST",
      headers: { "X-Request-ID": "req-cust-2" },
      body: JSON.stringify({ require_mfa: true, tenant_id: OTHER_TENANT, extra: "drop-me" }),
    }),
  );
  assert.equal(postRes.status, 200);
  assert.equal(seen[1].url, `http://go.test/api/tenants/${CUSTOMER_TENANT}/settings`);
  assert.equal(seen[1].method, "POST");
  assert.deepEqual(JSON.parse(seen[1].body!), { require_mfa: true });

  // Platform ADMIN — resolves strictly to PLATFORM_TENANT on /api/tenant/settings too.
  state.session = makeSession("ADMIN", PLATFORM_TENANT);
  const patchRes = await PATCH(
    new Request(`http://localhost/api/tenant/settings?tenantId=${CUSTOMER_TENANT}`, {
      method: "PATCH",
      headers: { "X-Request-ID": "req-plat-1" },
      body: JSON.stringify({ require_mfa: false, tenant_id: CUSTOMER_TENANT }),
    }),
  );
  assert.equal(patchRes.status, 200);
  assert.equal(seen[2].url, `http://go.test/api/tenants/${encodeURIComponent(PLATFORM_TENANT)}/settings`);
  assert.equal(seen[2].method, "POST");
  assert.deepEqual(JSON.parse(seen[2].body!), { require_mfa: false });
  assert.equal(seen[2].headers.get("authorization"), `Bearer jit-for-${PLATFORM_TENANT}`);
});

// ── 4. Non-boolean validation (400) ──────────────────────────────────────────

test("POST/PATCH /api/tenant/settings rejects non-boolean require_mfa and invalid JSON with 400 before upstream", async () => {
  const { POST, PATCH } = await import("../app/api/tenant/settings/route");
  let upstreamCalls = 0;
  globalThis.fetch = (async () => {
    upstreamCalls++;
    return Response.json({});
  }) as typeof fetch;

  state.session = makeSession("ADMIN", CUSTOMER_TENANT);
  const badBodies = [
    "{}",
    JSON.stringify({ require_mfa: "true" }),
    JSON.stringify({ require_mfa: 1 }),
    JSON.stringify({ require_mfa: null }),
    JSON.stringify([true]),
    "{not-json",
  ];

  for (const body of badBodies) {
    const rPost = await POST(new Request("http://localhost/api/tenant/settings", { method: "POST", body }));
    assert.equal(rPost.status, 400, `POST ${body}`);
    const rPatch = await PATCH(new Request("http://localhost/api/tenant/settings", { method: "PATCH", body }));
    assert.equal(rPatch.status, 400, `PATCH ${body}`);
  }
  assert.equal(upstreamCalls, 0);
});

// ── 5. apiSource.getOrganisation uses /api/tenant/settings + /api/usage ──────

test("apiSource.getOrganisation reads plan/status from /api/usage and require_mfa from /api/tenant/settings (never /api/organizations)", async () => {
  const { apiSource } = await import("./data/api-source");
  const calledPaths: string[] = [];

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calledPaths.push(url);
    if (url === "/api/tenant/settings") {
      return Response.json({
        tenant_id: CUSTOMER_TENANT,
        slug: "acme",
        name: "Acme Corp",
        plan: "free",
        status: "trial",
        require_mfa: true,
      });
    }
    if (url === "/api/usage") {
      return Response.json({
        plan: { id: "starter", name: "Starter" },
        status: "active",
        enforced: true,
        quotas: [
          { key: "team_members", used: 4, limit: 15 },
          { key: "cloud_accounts", used: 2, limit: 3 },
          { key: "scans_per_month", used: 7, limit: 200 },
        ],
      });
    }
    if (url === "/api/controls") {
      return Response.json({ controls: [{ id: "TC-1" }, { id: "TC-2" }] });
    }
    return Response.json({}, { status: 404 });
  }) as typeof fetch;

  const org = await apiSource.getOrganisation();
  assert.equal(org.id, CUSTOMER_TENANT);
  assert.equal(org.name, "Acme Corp");
  assert.equal(org.plan, "Starter");
  assert.equal(org.status, "active");
  assert.equal(org.requireMfa, true);
  assert.equal(org.quotaEnforced, true);
  assert.deepEqual(org.quotas, [
    { key: "team_members", used: 4, limit: 15 },
    { key: "cloud_accounts", used: 2, limit: 3 },
    { key: "scans_per_month", used: 7, limit: 200 },
  ]);
  assert.equal(org.controlsInBaseline, 2);
  assert.ok(calledPaths.includes("/api/tenant/settings"));
  assert.ok(calledPaths.includes("/api/usage"));
  assert.ok(!calledPaths.includes("/api/organizations"));
});

test("the MFA mandate cannot be switched on where sign-in does not announce it, on either route; switching it off still works", async () => {
  delete process.env.IDENTITY_SOURCE;
  const sent: string[] = [];
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    sent.push(String(init?.body));
    return Response.json({ ok: true });
  }) as typeof fetch;
  const settings = await import("../app/api/tenant/settings/route");
  const organizations = await import("../app/api/organizations/route");
  const call = (h: (r: Request) => Promise<Response>, method: string, on: boolean) =>
    h(new Request("http://localhost/api/x", { method, body: JSON.stringify({ require_mfa: on }) }));
  state.session = makeSession("ADMIN");
  for (const [h, method] of [[settings.POST, "POST"], [settings.PATCH, "PATCH"], [organizations.PATCH, "PATCH"]] as const) {
    const on = await call(h, method, true);
    assert.equal(on.status, 409);
    assert.equal((await on.json()).error, "mfa_mandate_unavailable");
    assert.equal((await call(h, method, false)).status, 200);
  }
  assert.deepEqual(sent, Array(3).fill(JSON.stringify({ require_mfa: false })));
});
