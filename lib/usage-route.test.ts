import { afterEach, mock, test } from "node:test";
import assert from "node:assert/strict";

const state = {
  session: {
    email: "admin@tenant.test",
    role: "ADMIN",
    tenantId: "11111111-2222-3333-4444-555555555555",
    jti: "jti-1",
    sat: 0,
    mfa: true,
    exp: Math.floor(Date.now() / 1000) + 600,
  },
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
    getJitToken: async () => "jit-token",
    isJitSessionUnavailable: () => false,
  },
});

mock.module("@/lib/users", {
  namedExports: {
    findByEmail: async () => ({ email: state.session.email, plan: "free" }),
  },
});

mock.module("@/lib/usage-accounting", {
  namedExports: {
    tenantUsage: async (tenantId: string) => ({
      tenant_id: tenantId,
      period: "2026-12",
      counters: {
        scans: 1,
        exports: 2,
        webhooks_delivered: 0,
        webhooks_failed: 0,
        notifications: 0,
        api_calls: 0,
        incidents_declared: 0,
        remediations_approved: 0,
      },
      active_users: 1,
    }),
    tenantUsageHistory: async (tenantId: string) => [
      {
        tenant_id: tenantId,
        period: "2026-12",
        counters: {
          scans: 1,
          exports: 2,
          webhooks_delivered: 0,
          webhooks_failed: 0,
          notifications: 0,
          api_calls: 0,
          incidents_declared: 0,
          remediations_approved: 0,
        },
        active_users: 1,
      },
    ],
  },
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("GET /api/usage propagates live Postgres scans_this_month, upstream limits, and enforced flag", async () => {
  const { GET } = await import("../app/api/usage/route");
  globalThis.fetch = (async () =>
    Response.json({
      plan: "starter",
      status: "active",
      enforced: true,
      usage: {
        team_members: { used: 4, limit: 10 },
        cloud_accounts: { used: 2, limit: 5 },
        scans_this_month: 9,
      },
    })) as typeof fetch;

  const res = await GET(new Request("http://localhost/api/usage"));
  assert.equal(res.status, 200);
  const body = (await res.json()) as {
    plan: { id: string };
    status: string;
    enforced: boolean;
    quotas: Array<{ key: string; used: number | null; limit: number; overage_allowed: boolean }>;
  };
  assert.equal(body.plan.id, "starter");
  assert.equal(body.status, "active");
  assert.equal(body.enforced, true);
  const byKey = new Map(body.quotas.map((q) => [q.key, q]));
  assert.deepEqual(byKey.get("team_members"), { key: "team_members", used: 4, limit: 10, pct: 40, overage_allowed: false });
  assert.deepEqual(byKey.get("cloud_accounts"), { key: "cloud_accounts", used: 2, limit: 5, pct: 40, overage_allowed: false });
  assert.deepEqual(byKey.get("scans_per_month"), { key: "scans_per_month", used: 9, limit: 200, pct: 4.5, overage_allowed: false });
});
