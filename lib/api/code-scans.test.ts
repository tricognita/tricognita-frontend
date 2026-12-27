import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_UPLOAD_BYTES, fetchCodeScan, isCodeScan, refusalText, resultText, submitCode, type CodeScan } from "./code-scans";

const scan: CodeScan = {
  id: "4f9c1d2e-0000-4000-8000-000000000001", source: "upload", name: "a.yaml", repository: null, commit: null, status: "complete",
  failed: 0, unknown: 0, existing: 0, truncated: false, resources_scanned: 1, resources_unsupported: 0, unsupported_resource_types: [],
  created_by: "a@example.com", created_at: "2026-01-01T00:00:00Z", files_total: 1, files_not_assessed: 0,
};
const answer = (status: number, body: unknown) => {
  globalThis.fetch = (async () => Response.json(body, { status })) as typeof fetch;
};

test("a result never reads as clean when something was not read", () => {
  assert.equal(resultText(scan), "No problems found");
  assert.equal(resultText({ ...scan, status: "not_assessed", files_not_assessed: 1 }), "Not assessed: no file could be read");
  assert.equal(resultText({ ...scan, status: "partial", files_total: 3, files_not_assessed: 2 }), "No problems found in what was read · 2 of 3 files not assessed");
  assert.equal(resultText({ ...scan, failed: 2, unknown: 1 }), "2 problems · 1 unknown");
});

test("an unreadable scan is an error, not an empty one", async () => {
  assert.equal(isCodeScan({ ...scan, status: "clean" }), false);
  answer(200, { ...scan });
  await assert.rejects(fetchCodeScan(scan.id), /not readable/); // no files
});

test("a file over the limit is refused before it is sent; refusals say what to do", async () => {
  globalThis.fetch = (async () => assert.fail("sent")) as typeof fetch;
  await assert.rejects(submitCode(new File([new Uint8Array(MAX_UPLOAD_BYTES + 1)], "big.zip")), /larger than 1 MB/);
  answer(400, { error: "unsafe_archive" });
  await assert.rejects(submitCode(new File(["x"], "a.zip")), /refused/);
  answer(403, { error: "insufficient_scope:scan:execute" });
  await assert.rejects(submitCode(new File(["x"], "a.yaml")), /role does not allow/);
  answer(500, { error: "internal detail" });
  await assert.rejects(submitCode(new File(["x"], "a.yaml")), (e: Error) => e.message === refusalText(undefined));
  answer(201, {});
  await assert.rejects(submitCode(new File(["x"], "a.yaml")), /could not be read/);
});
