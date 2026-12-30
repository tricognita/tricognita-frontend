import test from "node:test";
import assert from "node:assert/strict";
import { postIaCPatchPreviewRoute } from "@/app/api/iacpatch/preview/handlers";
import type { UpstreamDeps } from "@/lib/bff-upstream";

type SessionArg = Awaited<ReturnType<UpstreamDeps["getSession"]>>;
const SESSION: NonNullable<SessionArg> = {
  email: "secops@example.invalid",
  tenantId: "tenant-example",
  role: "SECOPS",
};

const VALID_RESP = {
  Template: "s3_block_public_access",
  FilePath: "infra/s3.tf",
  ResourceType: "aws_s3_bucket_public_access_block",
  ResourceName: "example",
  UnifiedDiff: "--- a/infra/s3.tf\n+++ b/infra/s3.tf\n",
  BeforeSHA256: "11".repeat(32),
  AfterSHA256: "22".repeat(32),
  Changed: true,
  DryRun: true,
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
  new Request("https://app.example.invalid/api/iacpatch/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });

test("POST /api/iacpatch/preview enforces 401, 400, and 1 MiB 413 cap before upstream", async () => {
  let called = false;
  const guardDeps = makeDeps({
    fetch: async () => {
      called = true;
      return new Response("{}", { status: 200 });
    },
  });

  const unauth = await postIaCPatchPreviewRoute(
    makeReq("{}"),
    { ...guardDeps, getSession: async () => null },
  );
  assert.equal(unauth.status, 401);

  const badJson = await postIaCPatchPreviewRoute(makeReq("{not-json"), guardDeps);
  assert.equal(badJson.status, 400);

  const big = await postIaCPatchPreviewRoute(makeReq("a".repeat((1 << 20) + 1)), guardDeps);
  assert.equal(big.status, 413);
  assert.equal(called, false);
});

test("POST /api/iacpatch/preview requires DryRun=true and fails closed on outage", async () => {
  const ok = await postIaCPatchPreviewRoute(makeReq("{}"), makeDeps());
  assert.equal(ok.status, 200);
  const body = (await ok.json()) as { DryRun: boolean };
  assert.equal(body.DryRun, true);

  const notDryRun = await postIaCPatchPreviewRoute(
    makeReq("{}"),
    makeDeps({
      fetch: async () =>
        new Response(JSON.stringify({ ...VALID_RESP, DryRun: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    }),
  );
  assert.equal(notDryRun.status, 502);

  const down = await postIaCPatchPreviewRoute(
    makeReq("{}"),
    makeDeps({
      fetch: async () => {
        throw new Error("ECONNREFUSED");
      },
    }),
  );
  assert.equal(down.status, 502);
});
