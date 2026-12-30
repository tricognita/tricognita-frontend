import test from "node:test";
import assert from "node:assert/strict";
import { postConfigDiffRoute } from "@/app/api/configdiff/handlers";
import type { UpstreamDeps } from "@/lib/bff-upstream";

type SessionArg = Awaited<ReturnType<UpstreamDeps["getSession"]>>;
const SESSION: NonNullable<SessionArg> = {
  email: "secops@example.invalid",
  tenantId: "tenant-example",
  role: "SECOPS",
};

const VALID_RESP = { diffs: [], count: 0 };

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
  new Request("https://app.example.invalid/api/configdiff", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });

test("POST /api/configdiff enforces 401, 400, and 1 MiB 413 cap before upstream", async () => {
  let called = false;
  const guardDeps = makeDeps({
    fetch: async () => {
      called = true;
      return new Response("{}", { status: 200 });
    },
  });

  const unauth = await postConfigDiffRoute(
    makeReq("{}"),
    { ...guardDeps, getSession: async () => null },
  );
  assert.equal(unauth.status, 401);

  const badJson = await postConfigDiffRoute(makeReq("[]"), guardDeps);
  assert.equal(badJson.status, 400);

  const big = await postConfigDiffRoute(makeReq("a".repeat((1 << 20) + 1)), guardDeps);
  assert.equal(big.status, 413);
  assert.equal(called, false);
});

test("POST /api/configdiff forwards valid 200 and fails closed on malformed 200 or outage", async () => {
  const ok = await postConfigDiffRoute(makeReq('{"before":[],"after":[]}'), makeDeps());
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), VALID_RESP);

  const badCount = await postConfigDiffRoute(
    makeReq("{}"),
    makeDeps({
      fetch: async () =>
        new Response(JSON.stringify({ diffs: [], count: 2 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    }),
  );
  assert.equal(badCount.status, 502);

  const down = await postConfigDiffRoute(
    makeReq("{}"),
    makeDeps({
      fetch: async () => {
        throw new Error("ECONNREFUSED");
      },
    }),
  );
  assert.equal(down.status, 502);
});
