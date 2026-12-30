import test from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "./client";
import { previewIaCPatch, toIaCPatchProposal, type IaCPatchPreviewRequest } from "./iacpatch";

const SAMPLE_REQ: IaCPatchPreviewRequest = {
  template: "s3_block_public_access",
  file_path: "infra/s3.tf",
  resource_name: "example_bucket_pab",
  content: 'resource "aws_s3_bucket_public_access_block" "example_bucket_pab" {}\n',
};

const SAMPLE_RESP = {
  Template: "s3_block_public_access",
  FilePath: "infra/s3.tf",
  ResourceType: "aws_s3_bucket_public_access_block",
  ResourceName: "example_bucket_pab",
  UnifiedDiff: "--- a/infra/s3.tf\n+++ b/infra/s3.tf\n",
  BeforeSHA256: "11".repeat(32),
  AfterSHA256: "22".repeat(32),
  Changed: true,
  DryRun: true,
};

test("parses valid dry-run IaC patch proposal", () => {
  assert.deepEqual(toIaCPatchProposal(SAMPLE_RESP), {
    template: SAMPLE_RESP.Template,
    filePath: SAMPLE_RESP.FilePath,
    resourceType: SAMPLE_RESP.ResourceType,
    resourceName: SAMPLE_RESP.ResourceName,
    unifiedDiff: SAMPLE_RESP.UnifiedDiff,
    beforeSha256: SAMPLE_RESP.BeforeSHA256,
    afterSha256: SAMPLE_RESP.AfterSHA256,
    changed: true,
    dryRun: true,
  });
});

test("rejects malformed or non-dry-run IaC patch responses", () => {
  for (const bad of [
    null,
    [],
    {},
    { ...SAMPLE_RESP, DryRun: false },
    { ...SAMPLE_RESP, DryRun: undefined },
    { ...SAMPLE_RESP, Template: "" },
    { ...SAMPLE_RESP, Changed: "true" },
    { ...SAMPLE_RESP, UnifiedDiff: null },
  ]) {
    assert.equal(toIaCPatchProposal(bad), null, JSON.stringify(bad));
  }
});

test("previewIaCPatch handles 200, 400, 413, 401, and malformed 200 without leaking secrets", async () => {
  const prev = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(SAMPLE_RESP), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;
    const ok = await previewIaCPatch(SAMPLE_REQ);
    assert.equal(ok.dryRun, true);
    assert.equal(ok.changed, true);

    const secret = "tok_live_iacpatch_secret_value";
    for (const [status, payload] of [
      [400, { error: "unsupported template", token: secret }],
      [413, { error: "iacpatch input exceeds 1 MiB limit", token: secret }],
      [401, { error: "authentication_required", token: secret }],
    ] as const) {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify(payload), { status })) as typeof fetch;
      await assert.rejects(
        () => previewIaCPatch(SAMPLE_REQ),
        (err: unknown) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.status, status);
          assert.doesNotMatch(err.message, new RegExp(secret));
          return true;
        },
      );
    }

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ...SAMPLE_RESP, DryRun: false }), { status: 200 })) as typeof fetch;
    await assert.rejects(() => previewIaCPatch(SAMPLE_REQ));
  } finally {
    globalThis.fetch = prev;
  }
});
