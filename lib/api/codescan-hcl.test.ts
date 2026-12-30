import test from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "./client";
import { scanHCL, toCodeScanHCLResult } from "./codescan-hcl";

const SAMPLE_RESP = {
  findings: [
    {
      rule_id: "TF-S3-001",
      severity: "high",
      resource_type: "aws_s3_bucket_public_access_block",
      resource_name: "example",
      line: 1,
      message: "Missing block_public_acls",
    },
  ],
  count: 1,
};

test("parses valid HCL scan results and empty results", () => {
  assert.deepEqual(toCodeScanHCLResult(SAMPLE_RESP), {
    findings: [
      {
        ruleId: "TF-S3-001",
        severity: "high",
        resourceType: "aws_s3_bucket_public_access_block",
        resourceName: "example",
        line: 1,
        message: "Missing block_public_acls",
      },
    ],
    count: 1,
  });
  assert.deepEqual(toCodeScanHCLResult({ findings: [], count: 0 }), { findings: [], count: 0 });
});

test("rejects malformed or inconsistent HCL scan responses", () => {
  for (const bad of [
    null,
    [],
    {},
    { findings: [], count: 1 },
    { findings: [{ rule_id: "TF-S3-001" }], count: 1 },
    { findings: [{ ...SAMPLE_RESP.findings[0], line: -1 }], count: 1 },
  ]) {
    assert.equal(toCodeScanHCLResult(bad), null, JSON.stringify(bad));
  }
});

test("scanHCL handles 200, 400, 413, 401, and malformed 200 without leaking secrets", async () => {
  const prev = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(SAMPLE_RESP), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;
    const ok = await scanHCL('resource "aws_s3_bucket" "example" {}');
    assert.equal(ok.count, 1);
    assert.equal(ok.findings[0].ruleId, "TF-S3-001");

    const secret = "tok_live_hcl_secret_value";
    for (const [status, payload] of [
      [400, { error: "invalid_hcl", token: secret }],
      [413, { error: "hcl input exceeds 1 MiB limit", token: secret }],
      [401, { error: "authentication_required", token: secret }],
    ] as const) {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify(payload), { status })) as typeof fetch;
      await assert.rejects(
        () => scanHCL("bad"),
        (err: unknown) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.status, status);
          assert.doesNotMatch(err.message, new RegExp(secret));
          return true;
        },
      );
    }

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ findings: [], count: 3 }), { status: 200 })) as typeof fetch;
    await assert.rejects(() => scanHCL("ok"));
  } finally {
    globalThis.fetch = prev;
  }
});
