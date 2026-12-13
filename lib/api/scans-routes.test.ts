// Route-handler tests for the extended-scan BFF routes: the real handlers run; only callUpstream is replaced, so each
// test sees exactly what the route would send to the Go API (path, headers, body) and what it refuses first.
// Needs `node --experimental-test-module-mocks` (see the "test" script). Synthetic data.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import type { UpstreamCall } from "@/lib/bff-upstream";

const calls: UpstreamCall[] = [];
let answer: () => Response = () => Response.json({}, { status: 200 });
mock.module("@/lib/bff-upstream", {
  namedExports: {
    callUpstream: async (call: UpstreamCall) => {
      calls.push(call);
      const refused = call.precheck?.();
      if (refused) return refused;
      return answer();
    },
  },
});

const SCAN_ID = "0b9d2c5e-6f43-4b8a-9d10-7a1f3e2c4b55";
const ACCOUNT = "11111111-2222-3333-4444-555555555555";
const IDEM = "scan-3f2a9c1e-0000-4000-8000-000000000001";
const reset = () => { calls.length = 0; answer = () => Response.json({}, { status: 200 }); };
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const body = { cloud_account_id: ACCOUNT, engine: "prowler", provider: "azure" };

async function create(b: unknown, headers: Record<string, string>) {
  const { POST } = await import("../../app/api/scans/route");
  return POST(new Request("http://localhost/api/scans", { method: "POST", body: JSON.stringify(b), headers }));
}

test("POST /api/scans passes a well-formed Idempotency-Key through unchanged", async () => {
  reset();
  answer = () => Response.json({ scan_id: SCAN_ID, status: "queued" }, { status: 202 });
  const r = await create(body, { "Idempotency-Key": IDEM });
  assert.equal(r.status, 202);
  assert.equal(calls[0].path, "/api/scans");
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(calls[0].headers, { "Idempotency-Key": IDEM });
  assert.deepEqual(JSON.parse(calls[0].body!), body);
  assert.equal(calls[0].validate!({ scan_id: SCAN_ID, status: "queued" }), null);
  assert.notEqual(calls[0].validate!({ status: "queued" }), null, "a create without a scan id is not a success");
});

test("POST /api/scans refuses a missing or malformed Idempotency-Key before the upstream", async () => {
  reset();
  let upstreamHit = false;
  answer = () => { upstreamHit = true; return Response.json({}); };
  const missing = await create(body, {});
  assert.equal(missing.status, 400);
  assert.equal((await missing.json()).error, "idempotency_key_required");
  for (const k of ["short", "has space in it 123456", "x".repeat(200), "semi;colon-0123456789"]) {
    const r = await create(body, { "Idempotency-Key": k });
    assert.equal(r.status, 400, k);
    assert.equal((await r.json()).error, "invalid_idempotency_key");
  }
  assert.equal(upstreamHit, false);
});

test("POST /api/scans strips unknown fields and refuses a bad body", async () => {
  reset();
  answer = () => Response.json({ scan_id: SCAN_ID, status: "queued" }, { status: 202 });
  await create({ ...body, tenant_id: "someone-else", requested_by: "x" }, { "Idempotency-Key": IDEM });
  assert.deepEqual(JSON.parse(calls[0].body!), body);
  const bad = await create({ ...body, provider: "mainframe" }, { "Idempotency-Key": IDEM });
  assert.equal(bad.status, 400);
});

test("POST /api/scans forwards valid services and excluded_checks", async () => {
  reset();
  answer = () => Response.json({ scan_id: SCAN_ID, status: "queued" }, { status: 202 });
  const scoped = { ...body, services: ["IAM", "s3"], excluded_checks: ["s3_bucket_public_read_prohibited"] };
  const r = await create(scoped, { "Idempotency-Key": IDEM });
  assert.equal(r.status, 202);
  assert.deepEqual(JSON.parse(calls[0].body!), {
    ...body,
    services: ["iam", "s3"],
    excluded_checks: ["s3_bucket_public_read_prohibited"],
  });
});

test("GET routes validate the id and forward only documented query parameters", async () => {
  reset();
  const results = (await import("../../app/api/scans/[id]/results/route")).GET;
  await results(new Request(`http://localhost/api/scans/${SCAN_ID}/results?verdict=ERROR&engine=prowler&cursor=c2&evil=1`), ctx(SCAN_ID));
  assert.equal(calls[0].path, `/api/scans/${SCAN_ID}/results?engine=prowler&verdict=ERROR&cursor=c2`);
  assert.equal((await results(new Request("http://localhost/x?verdict=OK"), ctx(SCAN_ID))).status, 400);
  assert.equal((await results(new Request("http://localhost/x"), ctx(".."))).status, 400);

  const one = (await import("../../app/api/scans/[id]/route")).GET;
  assert.equal((await one(new Request("http://localhost/x"), ctx("../engines"))).status, 400);

  const list = (await import("../../app/api/scans/route")).GET;
  reset();
  await list(new Request("http://localhost/api/scans?limit=20&cursor=abc&tenant=x"));
  assert.equal(calls[0].path, "/api/scans?limit=20&cursor=abc");
  assert.equal((await list(new Request("http://localhost/api/scans?limit=500"))).status, 400);
});

test("an upstream 404 (older API) is relayed as 404 so the screen can say 'not enabled'", async () => {
  reset();
  answer = () => Response.json({ error: "not_found" }, { status: 404 });
  const list = (await import("../../app/api/scans/route")).GET;
  assert.equal((await list(new Request("http://localhost/api/scans"))).status, 404);
  const engines = (await import("../../app/api/engines/route")).GET;
  assert.equal((await engines()).status, 404);
});

test("export relays the server's file for csv or json only and forwards X-Attribution", async () => {
  reset();
  const exp = (await import("../../app/api/scans/[id]/export/route")).GET;
  await exp(new Request(`http://localhost/x?format=csv`), ctx(SCAN_ID));
  assert.equal(calls[0].path, `/api/scans/${SCAN_ID}/export?format=csv`);
  assert.deepEqual(calls[0].raw?.contentTypes, ["text/csv"]);
  assert.deepEqual(calls[0].raw?.passHeaders, ["Content-Disposition", "X-Attribution"]);
  assert.equal((await exp(new Request(`http://localhost/x?format=xlsx`), ctx(SCAN_ID))).status, 400);
});

test("cancel forwards no browser body and turns an empty 202 into an acknowledgement, not 'cancelled'", async () => {
  reset();
  answer = () => new Response(null, { status: 202 });
  const cancel = (await import("../../app/api/scans/[id]/cancel/route")).POST;
  const r = await cancel(new Request("http://localhost/x", { method: "POST", body: JSON.stringify({ tenant: "x" }) }), ctx(SCAN_ID));
  assert.equal(r.status, 202);
  assert.deepEqual(await r.json(), { accepted: true });
  assert.equal(calls[0].body, "{}");
  assert.equal(calls[0].path, `/api/scans/${SCAN_ID}/cancel`);
});
