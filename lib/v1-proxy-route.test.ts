import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { apiRequiredRoles } from "@/lib/api-authz";
import { isRoleAllowed } from "@/lib/dashboard-authz";

mock.module("@/lib/jit-secret", {
  namedExports: {
    GO_API: "https://go.test",
    secretOrError: () => ({ secret: "test-jit-secret-minimum-32-characters-long" }),
  },
});

async function getProxyV1() {
  return (await import("@/lib/v1-proxy")).proxyV1;
}

test("api/v1 proxy rejects missing API key credentials with 401 before upstream fetch", async () => {
  const proxyV1 = await getProxyV1();
  let called = false;
  const req = new NextRequest("https://staging.tricognita.com/api/v1/scans");
  const res = await proxyV1(req, ["scans"], {
    fetchImpl: async () => {
      called = true;
      return new Response("{}");
    },
  });
  assert.equal(res.status, 401);
  assert.equal(called, false);
});

test("api/v1 proxy forwards GET /api/v1/scans with X-API-Key, query string, and origin secret without cookies", async () => {
  const proxyV1 = await getProxyV1();
  let seenUrl = "";
  let seenHeaders: Headers | undefined;
  const req = new NextRequest("https://staging.tricognita.com/api/v1/scans?limit=5", {
    headers: {
      "X-API-Key": "tck_0000000000000000000000000000000000000000000000000000000000000001",
      Cookie: "trico_session=must-not-forward",
    },
  });
  const res = await proxyV1(req, ["scans"], {
    goApi: "https://go.internal",
    env: { NODE_ENV: "production", API_ORIGIN_SECRET: "cf-origin-secret-0123456789abcdef0123456789" },
    fetchImpl: async (url, init) => {
      seenUrl = String(url);
      seenHeaders = new Headers(init?.headers);
      return Response.json({ scans: [] }, { status: 200 });
    },
  });
  assert.equal(res.status, 200);
  assert.equal(seenUrl, "https://go.internal/api/v1/scans?limit=5");
  assert.equal(
    seenHeaders?.get("x-api-key"),
    "tck_0000000000000000000000000000000000000000000000000000000000000001",
  );
  assert.equal(seenHeaders?.get("x-cloudflare-secret"), "cf-origin-secret-0123456789abcdef0123456789");
  assert.equal(seenHeaders?.get("cookie"), null);
});

test("api/v1 proxy forwards POST /api/v1/scans with Bearer auth and Idempotency-Key and preserves 429 Retry-After", async () => {
  const proxyV1 = await getProxyV1();
  let seenMethod = "";
  let seenBody = "";
  let seenIdem = "";
  const req = new NextRequest("https://staging.tricognita.com/api/v1/scans", {
    method: "POST",
    headers: {
      Authorization: "Bearer tck_0000000000000000000000000000000000000000000000000000000000000002",
      "Idempotency-Key": "idem-p4-1",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ provider: "aws" }),
  });
  const res = await proxyV1(req, ["scans"], {
    goApi: "https://go.internal",
    env: {},
    fetchImpl: async (_url, init) => {
      seenMethod = init?.method ?? "";
      const seenHeaders = new Headers(init?.headers);
      seenIdem = seenHeaders.get("idempotency-key") ?? "";
      seenBody = Buffer.from(init?.body as ArrayBuffer).toString("utf8");
      return Response.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": "12" } });
    },
  });
  assert.equal(seenMethod, "POST");
  assert.equal(seenIdem, "idem-p4-1");
  assert.equal(seenBody, '{"provider":"aws"}');
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("retry-after"), "12");
});

test("api/v1 proxy supports scan subroutes and rejects unknown routes, traversal, and wrong methods", async () => {
  const proxyV1 = await getProxyV1();
  const headers = { "X-API-Key": "tck_0000000000000000000000000000000000000000000000000000000000000001" };

  const badTrav = await proxyV1(
    new NextRequest("https://staging.tricognita.com/api/v1/%2e%2e/admin", { headers }),
    ["..", "admin"],
  );
  assert.equal(badTrav.status, 400);

  const badUnknown = await proxyV1(
    new NextRequest("https://staging.tricognita.com/api/v1/unknown", { headers }),
    ["unknown"],
  );
  assert.equal(badUnknown.status, 404);

  const badMethod = await proxyV1(
    new NextRequest("https://staging.tricognita.com/api/v1/controls", { method: "POST", headers, body: "{}" }),
    ["controls"],
  );
  assert.equal(badMethod.status, 405);

  let okUrl = "";
  const exportRes = await proxyV1(
    new NextRequest("https://staging.tricognita.com/api/v1/scans/scan-123/export?format=json", { headers }),
    ["scans", "scan-123", "export"],
    {
      goApi: "https://go.internal",
      env: {},
      fetchImpl: async (url) => {
        okUrl = String(url);
        return Response.json({ ok: true });
      },
    },
  );
  assert.equal(exportRes.status, 200);
  assert.equal(okUrl, "https://go.internal/api/v1/scans/scan-123/export?format=json");
});

test("api/v1 proxy lets through every public API address the Go API serves, with the right method only", async () => {
  const { matchV1Route } = await import("@/lib/v1-proxy");
  for (const p of ["alerts", "evidence", "openapi.json"]) {
    assert.equal(matchV1Route("GET", [p]), "allow", p);
    assert.equal(matchV1Route("POST", [p]), "method_not_allowed", p);
  }
  for (const p of [["mcp"], ["k8s", "audit"]]) {
    assert.equal(matchV1Route("POST", p), "allow", p.join("/"));
    assert.equal(matchV1Route("GET", p), "method_not_allowed", p.join("/"));
  }
  assert.equal(matchV1Route("POST", ["k8s", "other"]), "not_found");
  assert.equal(matchV1Route("POST", ["mcp", "x"]), "not_found");
});

test("api/v1 proxy returns 502 on upstream network error", async () => {
  const proxyV1 = await getProxyV1();
  const req = new NextRequest("https://staging.tricognita.com/api/v1/engines", {
    headers: { "X-API-Key": "tck_0000000000000000000000000000000000000000000000000000000000000001" },
  });
  const res = await proxyV1(req, ["engines"], {
    goApi: "https://go.internal",
    env: {},
    fetchImpl: async () => {
      throw new Error("ECONNREFUSED");
    },
  });
  assert.equal(res.status, 502);
});

test("public /api/v1 prefix and /dashboard/remediation/manual RBAC alignment", () => {
  assert.equal(apiRequiredRoles("/api/v1/scans", "GET"), "public");
  assert.equal(apiRequiredRoles("/api/v1/scans", "POST"), "public");
  assert.notEqual(apiRequiredRoles("/api/scans", "GET"), "public");
  assert.equal(
    isRoleAllowed("/dashboard/remediation/manual", "VIEWER"),
    isRoleAllowed("/dashboard/remediation", "VIEWER"),
  );
  assert.equal(
    isRoleAllowed("/dashboard/remediation/manual", "DESIGNER"),
    isRoleAllowed("/dashboard/remediation", "DESIGNER"),
  );
  assert.equal(isRoleAllowed("/dashboard/remediation/manual", "ADMIN"), true);
});
