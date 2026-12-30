import test from "node:test";
import assert from "node:assert/strict";
import { postK8sImagesRoute } from "@/app/api/k8s/images/handlers";
import type { UpstreamDeps } from "@/lib/bff-upstream";

type SessionArg = Awaited<ReturnType<UpstreamDeps["getSession"]>>;
const SESSION: NonNullable<SessionArg> = {
  email: "secops@example.invalid",
  tenantId: "tenant-example",
  role: "SECOPS",
};

const VALID_RESP = { images: [], workloads: 0 };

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

const makeReq = (body: string, contentType = "application/x-yaml") =>
  new Request("https://app.example.invalid/api/k8s/images", {
    method: "POST",
    headers: { "Content-Type": contentType },
    body,
  });

test("POST /api/k8s/images enforces 401, 400 empty body, and 1 MiB 413 cap before upstream", async () => {
  let called = false;
  const guardDeps = makeDeps({
    fetch: async () => {
      called = true;
      return new Response("{}", { status: 200 });
    },
  });

  assert.equal(
    (await postK8sImagesRoute(makeReq("kind: Pod"), { ...guardDeps, getSession: async () => null })).status,
    401,
  );
  assert.equal((await postK8sImagesRoute(makeReq("   "), guardDeps)).status, 400);
  assert.equal((await postK8sImagesRoute(makeReq("a".repeat((1 << 20) + 1)), guardDeps)).status, 413);
  assert.equal(called, false);
});

test("POST /api/k8s/images forwards valid 200 and fails closed on malformed 200 or outage", async () => {
  const ok = await postK8sImagesRoute(makeReq("apiVersion: v1\nkind: Pod\n"), makeDeps());
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), VALID_RESP);

  const malformed = await postK8sImagesRoute(
    makeReq("kind: Pod"),
    makeDeps({
      fetch: async () =>
        new Response(JSON.stringify({ images: "bad" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    }),
  );
  assert.equal(malformed.status, 502);

  const down = await postK8sImagesRoute(
    makeReq("kind: Pod"),
    makeDeps({
      fetch: async () => {
        throw new Error("ECONNREFUSED");
      },
    }),
  );
  assert.equal(down.status, 502);
});
