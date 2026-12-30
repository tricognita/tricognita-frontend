import test from "node:test";
import assert from "node:assert/strict";
import { fetchVerificationRuns } from "./assurance";
import { ApiError } from "./client";

const realFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = realFetch;
});

test("fetchVerificationRuns preserves FAILED runs, defaults unknown state to PENDING, and handles missing runs on 200", async () => {
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        runs: [
          {
            id: "run-failed",
            trigger: "MANUAL",
            state: "FAILED",
            startedAt: "2026-12-30T00:00:00Z",
            counts: { evaluated: 10, passed: 5, failed: 3, notAssessed: 2 },
            error: "provider timeout",
          },
          {
            id: "run-unknown",
            trigger: "UNKNOWN_TRIGGER",
            state: "UNRECOGNISED",
            startedAt: "2026-12-29T00:00:00Z",
          },
        ],
      }),
      { status: 200 },
    )) as typeof fetch;

  const got = await fetchVerificationRuns();
  assert.equal(got.length, 2);
  assert.equal(got[0].id, "run-failed");
  assert.equal(got[0].state, "FAILED");
  assert.equal(got[0].error, "provider timeout");
  assert.equal(got[1].state, "PENDING");
  assert.deepEqual(got[1].counts, { evaluated: 0, passed: 0, failed: 0, notAssessed: 0 });

  globalThis.fetch = (async () => new Response(JSON.stringify({}), { status: 200 })) as typeof fetch;
  assert.deepEqual(await fetchVerificationRuns(), []);
});

test("fetchVerificationRuns fails closed on malformed 200 response", async () => {
  globalThis.fetch = (async () => new Response("not-json", { status: 200 })) as typeof fetch;
  await assert.rejects(() => fetchVerificationRuns());
});

test("fetchVerificationRuns propagates 401, 403, and 502 without leaking secrets or returning empty list", async () => {
  const secret = "tok_live_assurance_secret_value";
  for (const [status, payload] of [
    [401, { error: "authentication_required", token: secret }],
    [403, { error: "forbidden", token: secret }],
    [502, { error: "backend_unreachable", token: secret }],
  ] as const) {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(payload), { status })) as typeof fetch;
    await assert.rejects(
      () => fetchVerificationRuns(),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, status);
        assert.doesNotMatch(err.message, new RegExp(secret));
        return true;
      },
    );
  }
});
