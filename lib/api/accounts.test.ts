import test from "node:test";
import assert from "node:assert/strict";
import { fetchCloudAccounts } from "./accounts";
import { ApiError } from "./client";

const realFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = realFetch;
});

test("fetchCloudAccounts maps valid accounts and fails closed on unknown connection/provider", async () => {
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        accounts: [
          {
            id: "acct-1",
            alias: "prod-example",
            provider: "aws",
            accountIdMasked: "•••• 0000",
            connection: "CONNECTED",
            regions: ["us-east-1"],
          },
          {
            id: "acct-2",
            alias: "unknown-state",
            provider: "something-new",
            accountIdMasked: "",
            connection: "UNRECOGNISED",
            regions: [],
          },
        ],
      }),
      { status: 200 },
    )) as typeof fetch;

  const got = await fetchCloudAccounts();
  assert.equal(got.length, 2);
  assert.equal(got[0].provider, "AWS");
  assert.equal(got[0].connection, "CONNECTED");
  assert.equal(got[0].accountIdMasked, "•••• 0000");

  // Unknown provider/connection never falls back to a scannable CONNECTED/CONNECTING state.
  assert.equal(got[1].provider, "UNKNOWN");
  assert.equal(got[1].connection, "SCAN_FAILURE");
  assert.equal(got[1].accountIdMasked, "••••");
});

test("fetchCloudAccounts returns empty array for empty or missing accounts field on 200", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ accounts: [] }), { status: 200 })) as typeof fetch;
  assert.deepEqual(await fetchCloudAccounts(), []);

  globalThis.fetch = (async () => new Response(JSON.stringify({}), { status: 200 })) as typeof fetch;
  assert.deepEqual(await fetchCloudAccounts(), []);
});

test("fetchCloudAccounts propagates 502 and 401 instead of returning an empty list", async () => {
  for (const [status, body] of [
    [502, { error: "backend_unreachable" }],
    [401, { error: "authentication_required" }],
  ] as const) {
    globalThis.fetch = (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
    await assert.rejects(
      () => fetchCloudAccounts(),
      (err: unknown) => err instanceof ApiError && err.status === status,
    );
  }
});

test("fetchCloudAccounts throws on malformed DTO instead of fabricating an account", async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ accounts: [{ id: "bad-dto" }] }), { status: 200 })) as typeof fetch;
  await assert.rejects(() => fetchCloudAccounts());
});
