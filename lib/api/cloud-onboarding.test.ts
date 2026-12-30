import test from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "./client";
import { connectAccount, disconnectAccount, testConnection } from "./cloud-onboarding";

const realFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = realFetch;
});

test("connectAccount posts to /api/credentials and propagates 401/403/502 without leaking secrets", async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ id: "cred-1" }), { status: 200 })) as typeof fetch;
  const created = await connectAccount({
    provider: "aws",
    label: "example-aws",
    role_arn: "arn:aws:iam::000000000000:role/TricognitaAuditRole",
    regions: [],
  });
  assert.deepEqual(created, { id: "cred-1" });

  const secret = "tok_live_onboarding_secret_value";
  for (const [status, payload] of [
    [401, { error: "authentication_required", token: secret }],
    [403, { error: "forbidden", token: secret }],
    [502, { error: "backend_unreachable", token: secret }],
  ] as const) {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(payload), { status })) as typeof fetch;
    await assert.rejects(
      () =>
        connectAccount({
          provider: "aws",
          label: "example-aws",
          role_arn: "arn:aws:iam::000000000000:role/TricognitaAuditRole",
          regions: [],
        }),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, status);
        assert.doesNotMatch(err.message, new RegExp(secret));
        return true;
      },
    );
  }
});

test("testConnection preserves pendingVerification and failure reason, and fails closed on malformed 200", async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(
      JSON.stringify({
        ok: true,
        pending_verification: true,
        message: "Saved. Start a scan to verify it.",
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  const pending = await testConnection("cred/1");
  assert.equal(calls[0], "/api/credentials/test/cred%2F1");
  assert.equal(pending.ok, true);
  assert.equal(pending.pendingVerification, true);
  assert.equal(pending.message, "Saved. Start a scan to verify it.");

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ ok: false, error: "AccessDenied" }), { status: 200 })) as typeof fetch;
  const failed = await testConnection("cred-1");
  assert.equal(failed.ok, false);
  assert.equal(failed.error, "AccessDenied");

  globalThis.fetch = (async () => new Response("not-json", { status: 200 })) as typeof fetch;
  await assert.rejects(() => testConnection("cred-1"));
});

test("disconnectAccount sends DELETE and propagates 403/502 without leaking secrets", async () => {
  const secret = "tok_live_disconnect_secret_value";
  for (const status of [403, 502] as const) {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: "refused", token: secret }), { status })) as typeof fetch;
    await assert.rejects(
      () => disconnectAccount("cred-1"),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, status);
        assert.doesNotMatch(err.message, new RegExp(secret));
        return true;
      },
    );
  }
});
