/**
 * verifyControl — "Verify now"'s BFF-calling function.
 *
 * Same rule as lib/api/remediation.test.ts: the browser sends only the
 * control id and the resource's opaque display id, and the response is
 * read exactly as the backend sent it — success, failure and NOT_ASSESSED
 * are all just whatever status string comes back, never guessed locally.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { verifyControl } from "./controls";
import { ApiError } from "./client";

interface Call {
  path: string;
  init?: RequestInit;
}

function mockFetch(status: number, body: unknown) {
  const calls: Call[] = [];
  (globalThis as { fetch?: typeof fetch }).fetch = (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    calls.push({ path: String(input), init });
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    } as Response;
  }) as typeof fetch;
  return calls;
}

test("verifyControl POSTs to the control's verify path with the resource as a query param", async () => {
  const calls = mockFetch(200, {
    controlId: "TC-DATA-02",
    resourceId: "res-abc123",
    verificationRunId: "run-1",
    status: "PASS",
  });
  const result = await verifyControl("TC-DATA-02", "res-abc123");

  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "/api/controls/TC-DATA-02/verify?resource=res-abc123");
  assert.equal(calls[0].init?.method, "POST");
  assert.equal(result.status, "PASS");
  assert.equal(result.verificationRunId, "run-1");
});

test("verifyControl URL-encodes both the control id and the resource id", async () => {
  const calls = mockFetch(200, { controlId: "x", resourceId: "y", verificationRunId: "r", status: "PASS" });
  await verifyControl("weird control/id", "weird resource/id");
  assert.equal(calls[0].path, "/api/controls/weird%20control%2Fid/verify?resource=weird%20resource%2Fid");
});

test("a FAIL/DRIFTED/NOT_ASSESSED result is returned as-is, never upgraded to PASS", async () => {
  for (const status of ["FAIL", "DRIFTED", "NOT_ASSESSED"]) {
    mockFetch(200, { controlId: "TC-DATA-02", resourceId: "res-abc123", verificationRunId: "run-1", status });
    const result = await verifyControl("TC-DATA-02", "res-abc123");
    assert.equal(result.status, status);
  }
});

test("resource_not_assessed (422) surfaces as an error, not a fabricated result", async () => {
  mockFetch(422, { error: "resource_not_assessed" });
  await assert.rejects(
    () => verifyControl("TC-DATA-02", "res-abc123"),
    (e: unknown) => e instanceof ApiError && e.status === 422,
  );
});

test("a forbidden response (role lacks runVerification) surfaces as an ApiError, not a silent no-op", async () => {
  mockFetch(403, { error: "insufficient_scope" });
  await assert.rejects(
    () => verifyControl("TC-DATA-02", "res-abc123"),
    (e: unknown) => e instanceof ApiError && e.status === 403,
  );
});

test("an unreachable backend surfaces as an error, never an empty/optimistic result", async () => {
  (globalThis as { fetch?: typeof fetch }).fetch = (async () => {
    throw new TypeError("network error");
  }) as typeof fetch;
  await assert.rejects(() => verifyControl("TC-DATA-02", "res-abc123"), ApiError);
});

test("fetchResources: 22 controls never exceed 4 requests in flight, and a 429 is retried once after Retry-After", async () => {
  const { fetchResources } = await import("./controls");
  const ids = Array.from({ length: 22 }, (_, i) => `TC-${i}`);
  let inFlight = 0, max = 0, results = 0;
  const seen = new Map<string, number>();
  (globalThis as { fetch?: typeof fetch }).fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path === "/api/controls") {
      return { ok: true, status: 200, json: async () => ({ controls: ids.map((id) => ({ id, resourcesInScope: 1 })) }) } as Response;
    }
    inFlight++; max = Math.max(max, inFlight); results++;
    await new Promise((r) => setTimeout(r, 2));
    inFlight--;
    const n = (seen.get(path) ?? 0) + 1;
    seen.set(path, n);
    if (path.endsWith("TC-3/results") && n === 1) {
      return { ok: false, status: 429, headers: new Headers({ "Retry-After": "0" }), json: async () => ({}) } as Response;
    }
    return { ok: true, status: 200, json: async () => ({ results: [], resources: [{ id: `r-${path}`, name: "n" }] }) } as Response;
  }) as typeof fetch;
  const res = await fetchResources();
  assert.ok(max <= 4, `max in flight ${max}`);
  assert.equal(results, 23); // 22 + one retry
  assert.equal(res.length, 22);
});

test("fetchResources: a control that keeps failing yields PartialResourcesError carrying what loaded", async () => {
  const { fetchResources, PartialResourcesError } = await import("./controls");
  (globalThis as { fetch?: typeof fetch }).fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path === "/api/controls") {
      return { ok: true, status: 200, json: async () => ({ controls: ["A", "B"].map((id) => ({ id, resourcesInScope: 1 })) }) } as Response;
    }
    if (path.includes("/B/")) return { ok: false, status: 500, json: async () => ({}) } as Response;
    return { ok: true, status: 200, json: async () => ({ results: [], resources: [{ id: "rA", name: "a" }] }) } as Response;
  }) as typeof fetch;
  await assert.rejects(fetchResources(), (e: unknown) => e instanceof PartialResourcesError && e.resources.length === 1 && e.failed === 1);
});
