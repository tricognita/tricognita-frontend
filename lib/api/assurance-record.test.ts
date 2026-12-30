import test from "node:test";
import assert from "node:assert/strict";
import { fetchAssuranceRecord } from "./assurance-record";
import { ApiError } from "./client";

const realFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = realFetch;
});

test("fetchAssuranceRecord maps valid record and preserves FAILED/NOT_ASSESSED states", async () => {
  const raw = {
    schema: "tricognita.assurance-record/v1",
    disclaimer: "Reference record only; not a certification.",
    organisation: "example-org",
    generatedAt: "2026-12-30T00:00:00Z",
    generatedBy: "system",
    period: { from: "2026-12-01T00:00:00Z", to: "2026-12-30T00:00:00Z" },
    scope: {
      accounts: [{ cloud: "AWS", label: "example", idMasked: "•••• 0000", regions: ["us-east-1"] }],
      regions: ["us-east-1"],
      environment: { declared: false, label: "" },
    },
    integrity: {
      status: "FAILED",
      recordsReferenced: 1,
      recordsVerified: 0,
      recordsFailed: 1,
      recordsUnchecked: 0,
      recordsMissing: 0,
      chainLinksBroken: 0,
      statement: "1 record failed hash verification.",
    },
    counts: { entries: 1, byLatestStatus: { NOT_ASSESSED: 1 } },
    controlsNotAssessed: [],
    entries: [
      {
        controlId: "TC-DATA-02",
        controlName: "Storage blocks public access",
        expectedState: "Block public access",
        resource: { id: "res-1", label: "example-bucket", type: "S3Bucket", identifierMasked: "••••0000" },
        cloud: "AWS",
        account: { label: "example", idMasked: "•••• 0000" },
        region: "us-east-1",
        environment: { declared: false, label: "" },
        original: {
          status: "FAIL",
          observedAt: "2026-12-20T00:00:00Z",
          evidence: { ref: "ev-1", integrity: "FAILED" },
        },
        latest: {
          status: "NOT_ASSESSED",
          observedAt: "2026-12-30T00:00:00Z",
          evidence: { ref: "ev-1", integrity: "FAILED" },
        },
        checks: [],
        subsequentChecks: 0,
        driftEvents: [],
        remediations: [],
      },
    ],
    truncated: false,
  };

  globalThis.fetch = (async () => new Response(JSON.stringify(raw), { status: 200 })) as typeof fetch;
  const got = await fetchAssuranceRecord();
  assert.equal(got.entries.length, 1);
  assert.equal(got.integrity.status, "FAILED");
  assert.equal(got.entries[0].latest.status, "NOT_ASSESSED");
  assert.equal(got.entries[0].original.evidence?.integrity, "FAILED");
});

test("fetchAssuranceRecord fails closed on malformed 200", async () => {
  globalThis.fetch = (async () => new Response("not-json", { status: 200 })) as typeof fetch;
  await assert.rejects(() => fetchAssuranceRecord());
});

test("fetchAssuranceRecord propagates 401, 403, and 502 without leaking secrets", async () => {
  const secret = "tok_live_assurance_record_secret";
  for (const [status, payload] of [
    [401, { error: "authentication_required", token: secret }],
    [403, { error: "forbidden", token: secret }],
    [502, { error: "backend_unreachable", token: secret }],
  ] as const) {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(payload), { status })) as typeof fetch;
    await assert.rejects(
      () => fetchAssuranceRecord(),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, status);
        assert.doesNotMatch(err.message, new RegExp(secret));
        return true;
      },
    );
  }
});
