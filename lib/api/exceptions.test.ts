import test from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "./client";
import {
  approveException,
  createException,
  fetchExceptions,
  revokeException,
  toException,
  type ExceptionDTO,
} from "./exceptions";

const realFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = realFetch;
});

const sampleDto = (over: Partial<ExceptionDTO> = {}): ExceptionDTO => ({
  id: "exc-1",
  controlId: "TC-DATA-02",
  resourceIds: ["res-1"],
  reason: "Legacy backup bucket scheduled for retirement",
  owner: "owner@example.invalid",
  requestedBy: "requester@example.invalid",
  createdAt: "2026-12-01T00:00:00Z",
  expiresAt: "2027-03-01T00:00:00Z",
  state: "PENDING",
  ...over,
});

test("toException maps valid states and fails closed on unknown state", () => {
  const mapped = toException(sampleDto({ resourceIds: null, state: "ACTIVE" }));
  assert.equal(mapped.state, "ACTIVE");
  assert.deepEqual(mapped.resourceIds, []);
  assert.equal(mapped.approvedBy, undefined);

  assert.throws(
    () => toException(sampleDto({ state: "UNKNOWN_STATE" })),
    (err: unknown) => err instanceof ApiError && err.status === 502,
  );
});

test("fetchExceptions parses 200 and fails closed on malformed 200", async () => {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify([sampleDto({ state: "ACTIVE" })]), { status: 200 })) as typeof fetch;
  const got = await fetchExceptions();
  assert.equal(got.length, 1);
  assert.equal(got[0].id, "exc-1");

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ exceptions: [] }), { status: 200 })) as typeof fetch;
  await assert.rejects(
    () => fetchExceptions(),
    (err: unknown) => err instanceof ApiError && err.status === 502,
  );

  globalThis.fetch = (async () => new Response("not-json", { status: 200 })) as typeof fetch;
  await assert.rejects(
    () => fetchExceptions(),
    (err: unknown) => err instanceof ApiError && /result is unknown/.test(err.message),
  );
});

test("fetchExceptions propagates 401, 403, and 502 without leaking secrets", async () => {
  const secret = "tok_live_exceptions_secret_value";
  for (const [status, payload] of [
    [401, { error: "authentication_required", token: secret }],
    [403, { error: "forbidden", token: secret }],
    [502, { error: "backend_unreachable", token: secret }],
  ] as const) {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(payload), { status })) as typeof fetch;
    await assert.rejects(
      () => fetchExceptions(),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, status);
        assert.doesNotMatch(err.message, new RegExp(secret));
        return true;
      },
    );
  }
});

test("create/approve/revoke send Idempotency-Key and URL-encoded ids", async () => {
  const calls: Array<{ url: string; method?: string; key?: string | null; body?: unknown }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = init?.headers as Record<string, string> | undefined;
    calls.push({
      url: String(input),
      method: init?.method,
      key: headers?.["Idempotency-Key"] ?? null,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return new Response(JSON.stringify(sampleDto()), { status: 200 });
  }) as typeof fetch;

  await createException(
    { controlId: "TC-DATA-02", reason: "  approved waiver  ", expiresAt: "2027-03-01T00:00:00Z" },
    "idem-key-1",
  );
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].url, "/api/exceptions");
  assert.equal(calls[0].key, "idem-key-1");
  assert.deepEqual(calls[0].body, {
    controlId: "TC-DATA-02",
    resourceIds: [],
    reason: "approved waiver",
    expiresAt: "2027-03-01T00:00:00Z",
  });

  await approveException("exc/1");
  assert.equal(calls[1].url, "/api/exceptions/exc%2F1/approve");
  assert.equal(calls[1].method, "POST");

  await revokeException("exc/1");
  assert.equal(calls[2].url, "/api/exceptions/exc%2F1");
  assert.equal(calls[2].method, "DELETE");
});
