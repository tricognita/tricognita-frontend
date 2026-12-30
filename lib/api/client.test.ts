import test from "node:test";
import assert from "node:assert/strict";
import { NotImplementedError } from "@/lib/data/types";
import { ApiError, apiDelete, apiGet, apiPost, apiSend, isAbortError, isDeniedError, mfaNeeded } from "./client";

const realFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = realFetch;
});

test("apiGet classifies 404/501 as NotImplementedError, 401/403 as denied, and preserves Retry-After on 429", async () => {
  globalThis.fetch = (async () => new Response("{}", { status: 404 })) as typeof fetch;
  await assert.rejects(() => apiGet("/x", "example"), NotImplementedError);

  globalThis.fetch = (async () => new Response("{}", { status: 501 })) as typeof fetch;
  await assert.rejects(() => apiGet("/x", "example"), NotImplementedError);

  const secret = "tok_live_client_secret_value";
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: "forbidden", token: secret }), { status: 403 })) as typeof fetch;
  await assert.rejects(
    () => apiGet("/x", "example"),
    (err: unknown) => {
      assert.ok(isDeniedError(err));
      assert.ok(err instanceof ApiError);
      assert.equal(err.code, "forbidden");
      assert.doesNotMatch(err.message, new RegExp(secret));
      return true;
    },
  );

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: "rate_limited" }), {
      status: 429,
      headers: { "Retry-After": "12" },
    })) as typeof fetch;
  await assert.rejects(
    () => apiGet("/x", "example"),
    (err: unknown) => err instanceof ApiError && err.status === 429 && err.retryAfterSeconds === 12,
  );
});

test("apiPost and apiDelete surface mfa_required, tenant_suspended, and 502 without leaking secrets", async () => {
  const secret = "tok_live_mutation_secret_value";

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: "mfa_required", token: secret }), { status: 403 })) as typeof fetch;
  await assert.rejects(
    () => apiPost("/x", "change settings", {}),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.message, mfaNeeded("change settings"));
      assert.doesNotMatch(err.message, new RegExp(secret));
      return true;
    },
  );

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ error: "tenant_suspended", message: "Your organisation is suspended.", token: secret }),
      { status: 403 },
    )) as typeof fetch;
  await assert.rejects(
    () => apiDelete("/x", "delete item", {}),
    (err: unknown) =>
      err instanceof ApiError && err.message === "Your organisation is suspended." && !err.message.includes(secret),
  );

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: "backend_unreachable", token: secret }), { status: 502 })) as typeof fetch;
  await assert.rejects(
    () => apiPost("/x", "save", {}),
    (err: unknown) =>
      err instanceof ApiError && err.status === 502 && !err.message.includes(secret),
  );
});

test("apiSend fails closed on unreadable 200 and preserves AbortError classification", async () => {
  globalThis.fetch = (async () => new Response("not-json", { status: 200 })) as typeof fetch;
  await assert.rejects(
    () => apiSend("PUT", "/x", "update policy", { enabled: true }),
    (err: unknown) => err instanceof ApiError && /result is unknown/.test(err.message),
  );

  const abortErr = new DOMException("aborted", "AbortError");
  assert.equal(isAbortError(abortErr), true);
  globalThis.fetch = (async () => {
    throw abortErr;
  }) as typeof fetch;
  await assert.rejects(() => apiGet("/x", "example"), isAbortError);
});
