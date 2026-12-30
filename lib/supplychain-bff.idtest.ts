import test from "node:test";
import assert from "node:assert/strict";
import { postSupplyChainEvaluateRoute } from "@/app/api/supplychain/evaluate/handlers";
import type { UpstreamDeps } from "@/lib/bff-upstream";

type SessionArg = Awaited<ReturnType<UpstreamDeps["getSession"]>>;
const SESSION: NonNullable<SessionArg> = {
  email: "secops@example.invalid",
  tenantId: "tenant-example",
  role: "SECOPS",
};

const VALID_RESP = {
  signature_evaluation: null,
  policy_decision: { Verdict: "ALLOW", Reasons: ["ok"] },
  disclosure: "Does not verify DSSE/cosign cryptographic signatures directly.",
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
  new Request("https://app.example.invalid/api/supplychain/evaluate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });

test("POST /api/supplychain/evaluate enforces 401, 400, and 1 MiB 413 cap before upstream", async () => {
  let called = false;
  const guardDeps = makeDeps({
    fetch: async () => {
      called = true;
      return new Response("{}", { status: 200 });
    },
  });

  const unauth = await postSupplyChainEvaluateRoute(
    makeReq("{}"),
    { ...guardDeps, getSession: async () => null },
  );
  assert.equal(unauth.status, 401);

  const badJson = await postSupplyChainEvaluateRoute(makeReq("{bad"), guardDeps);
  assert.equal(badJson.status, 400);

  const big = await postSupplyChainEvaluateRoute(makeReq("a".repeat((1 << 20) + 1)), guardDeps);
  assert.equal(big.status, 413);
  assert.equal(called, false);
});

test("POST /api/supplychain/evaluate preserves disclosure and fails closed on malformed 200 or outage", async () => {
  const ok = await postSupplyChainEvaluateRoute(makeReq("{}"), makeDeps());
  assert.equal(ok.status, 200);
  const body = (await ok.json()) as { disclosure: string };
  assert.match(body.disclosure, /DSSE\/cosign/);

  const noDisclosure = await postSupplyChainEvaluateRoute(
    makeReq("{}"),
    makeDeps({
      fetch: async () =>
        new Response(JSON.stringify({ ...VALID_RESP, disclosure: "" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    }),
  );
  assert.equal(noDisclosure.status, 502);

  const down = await postSupplyChainEvaluateRoute(
    makeReq("{}"),
    makeDeps({
      fetch: async () => {
        throw new Error("ECONNREFUSED");
      },
    }),
  );
  assert.equal(down.status, 502);
});
