import test from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "./client";
import { extractK8sImages, toK8sImageInventory } from "./k8s-images";

const DIGEST = `sha256:${"ab".repeat(32)}`;
const SAMPLE_RESP = {
  images: [
    {
      image: `ghcr.io/example/api@${DIGEST}`,
      digest: DIGEST,
      pinned: true,
      containers: [{ kind: "Deployment", namespace: "default", workload: "api", container: "app" }],
    },
  ],
  workloads: 1,
  not_checked: [{ kind: "ConfigMap", name: "cfg", reason: "unsupported_kind" }],
};

test("parses valid Kubernetes image inventory", () => {
  assert.deepEqual(toK8sImageInventory(SAMPLE_RESP), {
    images: SAMPLE_RESP.images,
    workloads: 1,
    notChecked: SAMPLE_RESP.not_checked,
  });
  assert.deepEqual(toK8sImageInventory({ images: [], workloads: 0 }), {
    images: [],
    workloads: 0,
    notChecked: [],
  });
});

test("rejects malformed Kubernetes image inventory responses", () => {
  for (const bad of [
    null,
    [],
    {},
    { images: [], workloads: -1 },
    { images: [{ image: "x" }], workloads: 1 },
    { images: [{ image: "x", pinned: true, containers: [{ kind: "Pod" }] }], workloads: 1 },
    { images: [], workloads: 0, not_checked: "bad" },
  ]) {
    assert.equal(toK8sImageInventory(bad), null, JSON.stringify(bad));
  }
});

test("extractK8sImages handles 200, 400, 413, 401, and malformed 200 without leaking secrets", async () => {
  const prev = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(SAMPLE_RESP), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;
    const ok = await extractK8sImages("apiVersion: v1\nkind: Pod\n");
    assert.equal(ok.workloads, 1);
    assert.equal(ok.images[0].pinned, true);

    const secret = "tok_live_k8s_images_secret";
    for (const [status, payload] of [
      [400, { error: "nothing_to_check", token: secret }],
      [413, { error: "manifest exceeds 1 MiB limit", token: secret }],
      [401, { error: "authentication_required", token: secret }],
    ] as const) {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify(payload), { status })) as typeof fetch;
      await assert.rejects(
        () => extractK8sImages("bad"),
        (err: unknown) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.status, status);
          assert.doesNotMatch(err.message, new RegExp(secret));
          return true;
        },
      );
    }

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ images: "nope" }), { status: 200 })) as typeof fetch;
    await assert.rejects(() => extractK8sImages("ok"));
  } finally {
    globalThis.fetch = prev;
  }
});
