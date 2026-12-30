import test from "node:test";
import assert from "node:assert/strict";
import { postCodeScanHCLRoute } from "@/app/api/codescan/hcl/handlers";
import type { UpstreamDeps } from "@/lib/bff-upstream";

type SessionArg = Awaited<ReturnType<UpstreamDeps["getSession"]>>;
const SESSION: NonNullable<SessionArg> = {
  email: "secops@example.invalid",
  tenantId: "tenant-example",
  role: "SECOPS",
};

const VALID_RESP = { findings: [], count: 0 };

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
  new Request("https://app.example.invalid/api/codescan/hcl", {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body,
  });

test("POST /api/codescan/hcl enforces 401, 400 empty body, and 1 MiB 413 cap before upstream", async () => {
  let called = false;
  const guardDeps = makeDeps({
    fetch: async () => {
      called = true;
      return new Response("{}", { status: 200 });
    },
  });

  assert.equal(
    (await postCodeScanHCLRoute(makeReq("resource \"x\" \"y\" {}"), { ...guardDeps, getSession: async () => null })).status,
    401,
  );
  assert.equal((await postCodeScanHCLRoute(makeReq("   "), guardDeps)).status, 400);
  assert.equal((await postCodeScanHCLRoute(makeReq("a".repeat((1 << 20) + 1)), guardDeps)).status, 413);
  assert.equal(called, false);
});

test("POST /api/codescan/hcl forwards raw HCL as text/plain and fails closed on malformed 200 or outage", async () => {
  let seenContentType = "";
  const ok = await postCodeScanHCLRoute(
    makeReq('resource "aws_s3_bucket" "example" {}'),
    makeDeps({
      fetch: async (_url, init) => {
        seenContentType = String((init?.headers as Record<string, string>)?.["Content-Type"] ?? "");
        return new Response(JSON.stringify(VALID_RESP), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    }),
  );
  assert.equal(ok.status, 200);
  assert.match(seenContentType, /^text\/plain/);

  const badCount = await postCodeScanHCLRoute(
    makeReq('resource "aws_s3_bucket" "example" {}'),
    makeDeps({
      fetch: async () =>
        new Response(JSON.stringify({ findings: [], count: 1 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    }),
  );
  assert.equal(badCount.status, 502);

  const down = await postCodeScanHCLRoute(
    makeReq('resource "aws_s3_bucket" "example" {}'),
    makeDeps({
      fetch: async () => {
        throw new Error("ECONNREFUSED");
      },
    }),
  );
  assert.equal(down.status, 502);
});
