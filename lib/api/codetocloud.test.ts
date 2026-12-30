import test from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "./client";
import {
  correlateCodeToCloud,
  toCodeToCloudReport,
  type CodeToCloudRequest,
} from "./codetocloud";

const SAMPLE_REQ: CodeToCloudRequest = {
  code: [
    {
      Repo: "example/infra",
      File: "s3.tf",
      Line: 10,
      RuleID: "TF-S3-001",
      ResourceKey: "example-bucket",
      CheckID: "s3_bucket_public_access_block",
      Severity: "high",
    },
  ],
  cloud: [
    {
      AccountID: "000000000000",
      Region: "us-east-1",
      ResourceARN: "arn:aws:s3:::example-bucket",
      CheckID: "s3_bucket_public_access_block",
      Severity: "high",
      Status: "FAIL",
    },
  ],
};

const SAMPLE_RESP = {
  counts: { MATCHED: 1 },
  correlations: [
    {
      status: "MATCHED",
      check_id: "s3_bucket_public_access_block",
      resource_key: "example-bucket",
      severity: "high",
      code: { repo: "example/infra", file: "s3.tf", line: 10, rule_id: "TF-S3-001" },
      cloud: {
        masked_account: "0000****0000",
        region: "us-east-1",
        resource_arn: "arn:aws:s3:::example-bucket",
        status: "FAIL",
      },
      summary: "IaC finding matches failing runtime resource.",
    },
  ],
};

test("parses valid code-to-cloud correlation report", () => {
  assert.deepEqual(toCodeToCloudReport(SAMPLE_RESP), {
    counts: { MATCHED: 1 },
    correlations: [
      {
        status: "MATCHED",
        checkId: "s3_bucket_public_access_block",
        resourceKey: "example-bucket",
        severity: "high",
        code: { repo: "example/infra", file: "s3.tf", line: 10, ruleId: "TF-S3-001" },
        cloud: {
          maskedAccount: "0000****0000",
          region: "us-east-1",
          resourceArn: "arn:aws:s3:::example-bucket",
          status: "FAIL",
        },
        summary: "IaC finding matches failing runtime resource.",
      },
    ],
  });
  assert.deepEqual(toCodeToCloudReport({ counts: {}, correlations: [] }), {
    counts: {},
    correlations: [],
  });
});

test("rejects malformed code-to-cloud correlation responses", () => {
  for (const bad of [
    null,
    [],
    {},
    { counts: { MATCHED: -1 }, correlations: [] },
    { counts: {}, correlations: [{ status: "MATCHED" }] },
    {
      counts: {},
      correlations: [{ ...SAMPLE_RESP.correlations[0], code: { repo: "x" } }],
    },
    {
      counts: {},
      correlations: [{ ...SAMPLE_RESP.correlations[0], cloud: { resource_arn: "x" } }],
    },
  ]) {
    assert.equal(toCodeToCloudReport(bad), null, JSON.stringify(bad));
  }
});

test("correlateCodeToCloud handles 200, 400, 413, 401, and malformed 200 without leaking secrets", async () => {
  const prev = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(SAMPLE_RESP), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;
    const ok = await correlateCodeToCloud(SAMPLE_REQ);
    assert.equal(ok.counts.MATCHED, 1);
    assert.equal(ok.correlations[0].cloud?.maskedAccount, "0000****0000");

    const secret = "tok_live_codetocloud_secret";
    for (const [status, payload] of [
      [400, { error: "invalid JSON", token: secret }],
      [413, { error: "codetocloud input exceeds 1 MiB limit", token: secret }],
      [401, { error: "authentication_required", token: secret }],
    ] as const) {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify(payload), { status })) as typeof fetch;
      await assert.rejects(
        () => correlateCodeToCloud(SAMPLE_REQ),
        (err: unknown) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.status, status);
          assert.doesNotMatch(err.message, new RegExp(secret));
          return true;
        },
      );
    }

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ counts: "bad" }), { status: 200 })) as typeof fetch;
    await assert.rejects(() => correlateCodeToCloud(SAMPLE_REQ));
  } finally {
    globalThis.fetch = prev;
  }
});
