import test from "node:test";
import assert from "node:assert/strict";
import { getIndiaCoverageRoute } from "@/app/api/compliance/india-coverage/handlers";
import type { UpstreamDeps } from "@/lib/bff-upstream";

type SessionArg = Awaited<ReturnType<UpstreamDeps["getSession"]>>;

const SESSION: NonNullable<SessionArg> = {
  email: "auditor@example.invalid",
  tenantId: "tenant-example",
  role: "AUDITOR",
};

function makeDeps(overrides: Partial<UpstreamDeps> = {}): UpstreamDeps {
  return {
    getSession: async () => SESSION,
    secret: () => ({ secret: "test-secret" }),
    mintToken: async () => "jit-token",
    goApi: "https://api.example.invalid",
    fetch: async () =>
      new Response(
        JSON.stringify({
          total_implemented: 678,
          rbi_mapped: 42,
          dpdp_mapped: 31,
          attribution: "Mapping metadata derived from upstream check catalogue.",
          note: "Reference counts only; not a certification.",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    ...overrides,
  };
}

test("GET /api/compliance/india-coverage refuses unauthenticated callers without calling upstream", async () => {
  let called = false;
  const res = await getIndiaCoverageRoute(
    makeDeps({
      getSession: async () => null,
      fetch: async () => {
        called = true;
        return new Response("{}", { status: 200 });
      },
    }),
  );
  assert.equal(res.status, 401);
  assert.equal(called, false);
});

test("GET /api/compliance/india-coverage forwards valid upstream response with JIT auth", async () => {
  let seenAuth = "";
  let seenUrl = "";
  const res = await getIndiaCoverageRoute(
    makeDeps({
      fetch: async (url, init) => {
        seenUrl = String(url);
        seenAuth = String((init?.headers as Record<string, string>)?.Authorization ?? "");
        return new Response(
          JSON.stringify({
            total_implemented: 678,
            rbi_mapped: 42,
            dpdp_mapped: 31,
            attribution: "Reference metadata",
            note: "Not a certification.",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    }),
  );
  assert.equal(res.status, 200);
  assert.equal(seenUrl, "https://api.example.invalid/api/compliance/india-coverage");
  assert.equal(seenAuth, "Bearer jit-token");
  const body = (await res.json()) as { total_implemented: number; note: string };
  assert.equal(body.total_implemented, 678);
  assert.equal(body.note, "Not a certification.");
});

test("GET /api/compliance/india-coverage fails closed on malformed 200, 404, and unreachable upstream", async () => {
  const malformed = await getIndiaCoverageRoute(
    makeDeps({
      fetch: async () =>
        new Response(JSON.stringify({ total_implemented: 10, rbi_mapped: 99 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    }),
  );
  assert.equal(malformed.status, 502);

  const missing = await getIndiaCoverageRoute(
    makeDeps({
      fetch: async () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 }),
    }),
  );
  assert.equal(missing.status, 404);

  const down = await getIndiaCoverageRoute(
    makeDeps({
      fetch: async () => {
        throw new Error("ECONNREFUSED");
      },
    }),
  );
  assert.equal(down.status, 502);
});
