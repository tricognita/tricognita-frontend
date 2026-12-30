import test from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "./client";
import {
  checkLabel,
  connectReturn,
  fetchGitHub,
  fetchPullRequests,
  githubError,
  mayOverride,
  startConnect,
} from "./code-github";

const realFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = realFetch;
});

const SAMPLE_OVERVIEW = {
  configured: true,
  installations: [],
  rules: [],
  policy: {
    version: 1,
    enabled: true,
    min_severity: "high",
    rules: [],
    updated_by: null,
    updated_at: null,
  },
};

test("fetchGitHub and fetchPullRequests parse valid 200 and fail closed on malformed 200", async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(SAMPLE_OVERVIEW), { status: 200 })) as typeof fetch;
  const ov = await fetchGitHub();
  assert.equal(ov.configured, true);
  assert.equal(ov.policy.version, 1);

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ configured: true }), { status: 200 })) as typeof fetch;
  await assert.rejects(() => fetchGitHub(), /not readable/);

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ pull_requests: [], more: true }), { status: 200 })) as typeof fetch;
  assert.deepEqual(await fetchPullRequests(), { pull_requests: [], more: true });

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ pull_requests: "bad" }), { status: 200 })) as typeof fetch;
  await assert.rejects(() => fetchPullRequests(), /not readable/);
});

test("startConnect only allows http(s) redirect URLs", async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ url: "https://github.com/apps/example/installations/new" }), {
      status: 200,
    })) as typeof fetch;
  assert.equal(await startConnect(), "https://github.com/apps/example/installations/new");

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ url: "javascript:alert(1)" }), { status: 200 })) as typeof fetch;
  await assert.rejects(() => startConnect(), /could not be read/);
});

test("fetchGitHub propagates 401/403/502 without leaking secrets, and githubError maps known codes honestly", async () => {
  const secret = "tok_live_github_secret_value";
  for (const [status, payload] of [
    [401, { error: "authentication_required", token: secret }],
    [403, { error: "mfa_required", token: secret }],
    [502, { error: "backend_unreachable", token: secret }],
  ] as const) {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(payload), { status })) as typeof fetch;
    await assert.rejects(
      () => fetchGitHub(),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, status);
        assert.doesNotMatch(err.message, new RegExp(secret));
        return true;
      },
    );
  }

  assert.match(githubError(new ApiError(403, "x", "mfa_required")), /two-step verification/i);
  assert.match(githubError(new Error(secret)), /could not be completed/i);
  assert.doesNotMatch(githubError(new Error(secret)), new RegExp(secret));
});

test("connectReturn, checkLabel, and mayOverride keep unverified states honest", () => {
  const state = "a".repeat(64);
  assert.deepEqual(connectReturn(new URLSearchParams(`state=${state}&code=abc&installation_id=42`)), {
    state,
    code: "abc",
    installation: 42,
  });
  assert.equal(connectReturn(new URLSearchParams("state=bad&code=abc&installation_id=42")), null);

  assert.equal(checkLabel({ status: "failed", conclusion: "action_required", overridden_by: null }), "Could not be checked");
  assert.equal(checkLabel({ status: "done", conclusion: "action_required", overridden_by: null }), "Not fully checked");
  assert.equal(checkLabel({ status: "done", conclusion: "success", overridden_by: null }), "Nothing blocked");
  assert.equal(mayOverride({ status: "done", conclusion: "failure" }), true);
  assert.equal(mayOverride({ status: "queued", conclusion: "failure" }), false);
});
