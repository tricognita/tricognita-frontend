import test from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "./client";
import { diffConfigs, toConfigDiffResult, type ConfigDiffRequest } from "./configdiff";

const SAMPLE_REQ: ConfigDiffRequest = {
  before: [
    {
      resourceType: "AWS::S3::Bucket",
      resourceId: "example-bucket",
      region: "us-east-1",
      configuration: { versioning: "Suspended" },
    },
  ],
  after: [
    {
      resourceType: "AWS::S3::Bucket",
      resourceId: "example-bucket",
      region: "us-east-1",
      configuration: { versioning: "Enabled" },
    },
  ],
};

const SAMPLE_RESP = {
  diffs: [
    {
      resourceType: "AWS::S3::Bucket",
      resourceId: "example-bucket",
      region: "us-east-1",
      kind: "MODIFIED",
      fieldDiffs: [{ path: "configuration.versioning", kind: "MODIFIED", before: "Suspended", after: "Enabled" }],
    },
  ],
  count: 1,
};

test("parses valid configdiff response and empty diff list", () => {
  assert.deepEqual(toConfigDiffResult(SAMPLE_RESP), SAMPLE_RESP);
  assert.deepEqual(toConfigDiffResult({ diffs: [], count: 0 }), { diffs: [], count: 0 });
  assert.deepEqual(
    toConfigDiffResult({
      diffs: [{ resourceType: "AWS::S3::Bucket", resourceId: "b", region: "us-east-1", kind: "ADDED" }],
      count: 1,
    }),
    {
      diffs: [{ resourceType: "AWS::S3::Bucket", resourceId: "b", region: "us-east-1", kind: "ADDED", fieldDiffs: [] }],
      count: 1,
    },
  );
});

test("rejects malformed or inconsistent configdiff responses", () => {
  for (const bad of [
    null,
    [],
    {},
    { diffs: [], count: 1 },
    { diffs: [{ resourceType: "AWS::S3::Bucket" }], count: 1 },
    { diffs: [{ ...SAMPLE_RESP.diffs[0], fieldDiffs: [{ path: "a" }] }], count: 1 },
    { diffs: [{ ...SAMPLE_RESP.diffs[0], fieldDiffs: "bad" }], count: 1 },
  ]) {
    assert.equal(toConfigDiffResult(bad), null, JSON.stringify(bad));
  }
});

test("diffConfigs handles 200, 400, 413, 401, and malformed 200 without leaking secrets", async () => {
  const prev = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(SAMPLE_RESP), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;
    const ok = await diffConfigs(SAMPLE_REQ);
    assert.equal(ok.count, 1);
    assert.equal(ok.diffs[0].kind, "MODIFIED");

    const secret = "tok_live_configdiff_secret_value";
    for (const [status, payload] of [
      [400, { error: "invalid JSON", token: secret }],
      [413, { error: "configdiff input exceeds 1 MiB limit", token: secret }],
      [401, { error: "authentication_required", token: secret }],
    ] as const) {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify(payload), { status })) as typeof fetch;
      await assert.rejects(
        () => diffConfigs(SAMPLE_REQ),
        (err: unknown) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.status, status);
          assert.doesNotMatch(err.message, new RegExp(secret));
          return true;
        },
      );
    }

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ diffs: [], count: 2 }), { status: 200 })) as typeof fetch;
    await assert.rejects(() => diffConfigs(SAMPLE_REQ));
  } finally {
    globalThis.fetch = prev;
  }
});
