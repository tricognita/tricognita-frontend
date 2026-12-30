import test from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "./client";
import { downloadReport } from "./report-download";

const realFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = realFetch;
});

test("downloadReport parses CSV and JSON with Content-Disposition filename", async () => {
  globalThis.fetch = (async () =>
    new Response("control,status\nTC-DATA-02,FAIL\n", {
      status: 200,
      headers: { "content-disposition": 'attachment; filename="audit-2026.csv"' },
    })) as typeof fetch;
  const csv = await downloadReport("/api/reports/r1/download?format=csv", "csv");
  assert.equal(csv.filename, "audit-2026.csv");
  assert.equal(csv.type, "text/csv;charset=utf-8");
  assert.match(csv.text, /TC-DATA-02,FAIL/);

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-disposition": 'attachment; filename="audit-2026.json"' },
    })) as typeof fetch;
  const json = await downloadReport("/api/reports/r1/download?format=json", "json");
  assert.equal(json.filename, "audit-2026.json");
  assert.equal(json.type, "application/json");
});

test("downloadReport fails closed on empty body or unreadable JSON", async () => {
  globalThis.fetch = (async () => new Response("   ", { status: 200 })) as typeof fetch;
  await assert.rejects(
    () => downloadReport("/api/reports/r1/download?format=csv", "csv"),
    (err: unknown) => err instanceof ApiError && err.status === 502 && /empty/.test(err.message),
  );

  globalThis.fetch = (async () => new Response("{bad json", { status: 200 })) as typeof fetch;
  await assert.rejects(
    () => downloadReport("/api/reports/r1/download?format=json", "json"),
    (err: unknown) => err instanceof ApiError && err.status === 502 && /could not be read/.test(err.message),
  );
});

test("downloadReport propagates 401 (after failed refresh), 403, 404, and 502 without leaking secrets", async () => {
  const secret = "tok_live_report_secret_value";

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/auth/refresh")) return new Response("{}", { status: 401 });
    return new Response(JSON.stringify({ error: "authentication_required", token: secret }), { status: 401 });
  }) as typeof fetch;
  await assert.rejects(
    () => downloadReport("/api/reports/r1/download?format=json", "json"),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 401);
      assert.doesNotMatch(err.message, new RegExp(secret));
      return true;
    },
  );

  for (const status of [403, 404, 502] as const) {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: "failed", token: secret }), { status })) as typeof fetch;
    await assert.rejects(
      () => downloadReport("/api/reports/r1/download?format=json", "json"),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, status);
        assert.doesNotMatch(err.message, new RegExp(secret));
        return true;
      },
    );
  }
});
