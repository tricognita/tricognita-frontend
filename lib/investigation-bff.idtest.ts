import test from "node:test";
import assert from "node:assert/strict";
import { postInvestigationRoute } from "@/app/api/investigation/handlers";
import type { UpstreamDeps } from "@/lib/bff-upstream";

type SessionArg = Awaited<ReturnType<UpstreamDeps["getSession"]>>;
const SESSION: NonNullable<SessionArg> = {
  email: "secops@example.invalid",
  tenantId: "tenant-example",
  role: "SECOPS",
};

const VALID_RESP = {
  root_id: "node-1",
  max_depth: 3,
  truncated: false,
  reachable_assets: [],
  connected_identities: [],
  timeline: [],
};

function makeDeps(overrides: Partial<UpstreamDeps> = {}): UpstreamDeps {
  return {
    getSession: async () => SESSION,
    secret: () => ({ secret: "test-secret" }),
    mintToken: async () => "jit-token",
    goApi: "https://api.example.invalid",
    fetch: async () =>
      new Response(JSON.stringify(VALID_RESP), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ...overrides,
  };
}

const makeReq = (body: string) =>
  new Request("https://app.example.invalid/api/investigation", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });

test("POST /api/investigation enforces 401, 400, and 1 MiB 413 cap before upstream", async () => {
  let called = false;
  const guardDeps = makeDeps({
    fetch: async () => {
      called = true;
      return new Response("{}", { status: 200 });
    },
  });

  assert.equal(
    (await postInvestigationRoute(makeReq("{}"), { ...guardDeps, getSession: async () => null })).status,
    401,
  );
  assert.equal((await postInvestigationRoute(makeReq("{bad"), guardDeps)).status, 400);
  assert.equal((await postInvestigationRoute(makeReq("a".repeat((1 << 20) + 1)), guardDeps)).status, 413);
  assert.equal(called, false);
});

test("POST /api/investigation forwards valid 200 and fails closed on malformed 200 or outage", async () => {
  const ok = await postInvestigationRoute(makeReq('{"root_id":"node-1","nodes":[],"edges":[]}'), makeDeps());
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), VALID_RESP);

  const malformed = await postInvestigationRoute(
    makeReq("{}"),
    makeDeps({
      fetch: async () =>
        new Response(JSON.stringify({ root_id: "node-1" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    }),
  );
  assert.equal(malformed.status, 502);

  const down = await postInvestigationRoute(
    makeReq("{}"),
    makeDeps({
      fetch: async () => {
        throw new Error("ECONNREFUSED");
      },
    }),
  );
  assert.equal(down.status, 502);
});
