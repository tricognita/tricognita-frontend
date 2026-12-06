import test from "node:test";
import assert from "node:assert/strict";
import { fetchControls, fetchControl } from "./controls";

function mockFetch(status: number, body: unknown) {
  let n = 0;
  (globalThis as { fetch?: typeof fetch }).fetch = (async () => {
    n++;
    await new Promise((r) => setTimeout(r, 10));
    return { ok: status < 300, status, json: async () => body } as Response;
  }) as typeof fetch;
  return () => n;
}

const dto = { id: "TC-DATA-02", name: "n", description: "", whyItMatters: "", domain: "STORAGE", expectedState: "e", severity: "HIGH", provider: "AWS", status: "FAIL" };

test("PERF-1: concurrent catalogue reads share one request; the next read asks again", async () => {
  const calls = mockFetch(200, { controls: [dto] });
  const [a, b, c] = await Promise.all([fetchControls(), fetchControls(), fetchControl("TC-DATA-02")]);
  assert.equal(calls(), 1);
  assert.equal(a.length, 1);
  assert.equal(b[0].id, "TC-DATA-02");
  assert.equal(c?.id, "TC-DATA-02");
  await fetchControls();
  assert.equal(calls(), 2, "nothing is cached once the request has settled");
});

test("PERF-1: a failed catalogue read is not remembered", async () => {
  const calls = mockFetch(503, { error: "down" });
  await assert.rejects(fetchControls());
  await assert.rejects(fetchControls());
  assert.equal(calls(), 2);
});
