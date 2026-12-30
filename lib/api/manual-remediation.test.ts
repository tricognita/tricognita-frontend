import test from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "./client";
import {
  approveManualRemediation,
  fetchManualRemediations,
  proposeManualRemediation,
  recordManualApplied,
  verifyManualRemediation,
} from "./manual-remediation";

const realFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = realFetch;
});

const SAMPLE_DTO = {
  id: "mr-1",
  controlId: "TC-DATA-02",
  resourceId: "res-1",
  resourceLabel: "example-bucket",
  state: "APPLIED",
  proposal: {
    change: "Enable Block Public Access",
    scope: "Bucket",
    expectedResult: "Public access blocked",
    rollback: "Restore previous policy",
    proposedBy: "engineer@example.invalid",
    proposedAt: "2026-12-30T00:00:00Z",
  },
  approval: { approvedBy: "approver@example.invalid", approvedAt: "2026-12-30T00:05:00Z" },
  execution: { basis: "CUSTOMER_STATED", executor: "customer", method: "CONSOLE" },
  verification: null,
  outcome: "PENDING_VERIFICATION",
};

test("fetchManualRemediations encodes control filter, handles empty 200, and keeps unverified state honest", async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    if (calls.length === 1) {
      return new Response(JSON.stringify({ remediations: [SAMPLE_DTO] }), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  }) as typeof fetch;

  const got = await fetchManualRemediations("TC-DATA-02/extra");
  assert.equal(calls[0], "/api/remediation/manual?control=TC-DATA-02%2Fextra");
  assert.equal(got.length, 1);
  assert.equal(got[0].outcome, "NOT_VERIFIED");
  assert.equal(got[0].verification, null);

  assert.deepEqual(await fetchManualRemediations(), []);
  assert.equal(calls[1], "/api/remediation/manual");
});

test("fetchManualRemediations fails closed on malformed 200", async () => {
  globalThis.fetch = (async () => new Response("not-json", { status: 200 })) as typeof fetch;
  await assert.rejects(() => fetchManualRemediations());
});

test("manual remediation mutations URL-encode ids and hit the exact endpoints", async () => {
  const calls: Array<{ url: string; method?: string }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method });
    return new Response(JSON.stringify({ id: "mr-1", verificationStatus: "FAIL", outcome: "NOT_FIXED" }), {
      status: 200,
    });
  }) as typeof fetch;

  await proposeManualRemediation({
    controlId: "TC-DATA-02",
    resourceId: "res-1",
    proposedChange: "Enable BPA",
  });
  await approveManualRemediation("mr/1");
  await recordManualApplied("mr/1", {
    appliedBy: "engineer@example.invalid",
    method: "CONSOLE",
    appliedAt: "2026-12-30T01:00:00Z",
  });
  const res = await verifyManualRemediation("mr/1");
  assert.equal(res.verificationStatus, "FAIL");
  assert.deepEqual(calls, [
    { url: "/api/remediation/manual", method: "POST" },
    { url: "/api/remediation/manual/mr%2F1/approve", method: "POST" },
    { url: "/api/remediation/manual/mr%2F1/applied", method: "POST" },
    { url: "/api/remediation/manual/mr%2F1/verify", method: "POST" },
  ]);
});

test("fetchManualRemediations propagates 401, 403, and 502 without leaking secrets", async () => {
  const secret = "tok_live_manual_remed_secret_value";
  for (const [status, payload] of [
    [401, { error: "authentication_required", token: secret }],
    [403, { error: "forbidden", token: secret }],
    [502, { error: "backend_unreachable", token: secret }],
  ] as const) {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(payload), { status })) as typeof fetch;
    await assert.rejects(
      () => fetchManualRemediations(),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, status);
        assert.doesNotMatch(err.message, new RegExp(secret));
        return true;
      },
    );
  }
});
