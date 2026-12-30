import test from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "./client";
import {
  runInvestigation,
  toInvestigationSummary,
  type InvestigationRequest,
} from "./investigation";

const SAMPLE_REQ: InvestigationRequest = {
  root_id: "node-1",
  nodes: [{ id: "node-1", kind: "asset", label: "example-bucket" }],
  edges: [],
  events: [],
};

const SAMPLE_RESP = {
  root_id: "node-1",
  max_depth: 3,
  truncated: false,
  reachable_assets: [{ id: "node-1", kind: "asset", label: "example-bucket" }],
  connected_identities: [],
  timeline: [
    {
      id: "evt-1",
      resource_id: "node-1",
      event_type: "PutBucketPolicy",
      severity: "high",
      timestamp: "2026-12-20T00:00:00Z",
      summary: "Policy changed",
    },
  ],
};

test("parses valid investigation summary", () => {
  assert.deepEqual(toInvestigationSummary(SAMPLE_RESP), {
    rootId: "node-1",
    maxDepth: 3,
    truncated: false,
    reachableAssets: SAMPLE_RESP.reachable_assets,
    connectedIdentities: [],
    timeline: SAMPLE_RESP.timeline,
  });
});

test("rejects malformed investigation summaries", () => {
  for (const bad of [
    null,
    [],
    {},
    { ...SAMPLE_RESP, truncated: "no" },
    { ...SAMPLE_RESP, max_depth: -1 },
    { ...SAMPLE_RESP, reachable_assets: [{ id: "x" }] },
    { ...SAMPLE_RESP, timeline: [{ id: "e1" }] },
  ]) {
    assert.equal(toInvestigationSummary(bad), null, JSON.stringify(bad));
  }
});

test("runInvestigation handles 200, 400, 413, 401, and malformed 200 without leaking secrets", async () => {
  const prev = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(SAMPLE_RESP), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;
    const ok = await runInvestigation(SAMPLE_REQ);
    assert.equal(ok.rootId, "node-1");
    assert.equal(ok.timeline.length, 1);

    const secret = "tok_live_investigation_secret";
    for (const [status, payload] of [
      [400, { error: "invalid JSON", token: secret }],
      [413, { error: "investigation input exceeds 1 MiB limit", token: secret }],
      [401, { error: "authentication_required", token: secret }],
    ] as const) {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify(payload), { status })) as typeof fetch;
      await assert.rejects(
        () => runInvestigation(SAMPLE_REQ),
        (err: unknown) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.status, status);
          assert.doesNotMatch(err.message, new RegExp(secret));
          return true;
        },
      );
    }

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ root_id: "node-1" }), { status: 200 })) as typeof fetch;
    await assert.rejects(() => runInvestigation(SAMPLE_REQ));
  } finally {
    globalThis.fetch = prev;
  }
});
