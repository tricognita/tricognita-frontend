import test from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "./client";
import { fetchEvidence } from "./evidence";

const realFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = realFetch;
});

test("fetchEvidence keeps FAILED integrity records and handles missing evidence array on 200", async () => {
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        evidence: [
          {
            id: "ev-1",
            kind: "CONTROL_VERIFICATION",
            controlId: "TC-DATA-02",
            runId: "run-1",
            recordedAt: "2026-12-30T00:00:00Z",
            integrity: "FAILED",
            summary: "Hash mismatch detected",
          },
          {
            id: "ev-2",
            kind: "REMEDIATION",
            recordedAt: "2026-12-29T00:00:00Z",
            integrity: "VERIFIED",
            summary: "Remediation verified",
          },
        ],
      }),
      { status: 200 },
    )) as typeof fetch;

  const got = await fetchEvidence();
  assert.equal(got.length, 2);
  assert.equal(got[0].id, "ev-1");
  assert.equal(got[0].integrity, "FAILED");
  assert.equal(got[1].integrity, "VERIFIED");

  globalThis.fetch = (async () => new Response(JSON.stringify({}), { status: 200 })) as typeof fetch;
  assert.deepEqual(await fetchEvidence(), []);
});

test("fetchEvidence fails closed on malformed 200 response", async () => {
  globalThis.fetch = (async () => new Response("not-json", { status: 200 })) as typeof fetch;
  await assert.rejects(() => fetchEvidence());
});

test("fetchEvidence propagates 401, 403, and 502 without leaking secrets or returning empty list", async () => {
  const secret = "tok_live_evidence_secret_value";
  for (const [status, payload] of [
    [401, { error: "authentication_required", token: secret }],
    [403, { error: "forbidden", token: secret }],
    [502, { error: "backend_unreachable", token: secret }],
  ] as const) {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(payload), { status })) as typeof fetch;
    await assert.rejects(
      () => fetchEvidence(),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, status);
        assert.doesNotMatch(err.message, new RegExp(secret));
        return true;
      },
    );
  }
});
