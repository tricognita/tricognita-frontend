// Route-level behaviour of GET /api/integrations/company-os/leads with no lead store configured (no Redis env):
// authentication first and uniform, a store that cannot be read is 503 and never an empty 200.
import { test } from "node:test";
import assert from "node:assert/strict";

for (const k of ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"]) delete process.env[k];
// Test values printed in the contract; never configured anywhere deployed.
process.env.COMPANYOS_PULL_SECRET = "TEST-ONLY-pull-secret-0123456789abcdef-not-for-any-real-system!!";
process.env.COMPANYOS_INTAKE_SECRET = "TEST-ONLY-intake-secret-0123456789abcdef-not-for-any-real-system";

const BASE = "http://localhost/api/integrations/company-os/leads";
const now = () => Math.floor(Date.now() / 1000);

async function get(query: string, header: string | null, ip: string) {
  const { GET } = await import("../app/api/integrations/company-os/leads/route");
  const { NextRequest } = await import("next/server");
  const headers: Record<string, string> = { "cf-connecting-ip": ip };
  if (header) headers["x-companyos-auth"] = header;
  return GET(new NextRequest(`${BASE}${query}`, { headers }));
}

test("missing, wrong and stale credentials are the same 401 with the same body, and nothing is cached", async () => {
  const { signPull } = await import("./company-os-export");
  const good = process.env.COMPANYOS_PULL_SECRET!;
  const cases: Array<[string | null, string]> = [
    [null, "missing"],
    ["t=1,v1=" + "0".repeat(64), "stale and wrong"],
    [signPull("x".repeat(40), "", "50", now()), "wrong secret"],
    [signPull(good, "", "50", now() - 1000), "stale"],
    [signPull(good, "", "10", now()), "signed for another limit"],
  ];
  const bodies = new Set<string>();
  for (const [h, why] of cases) {
    const r = await get("?limit=50", h, "203.0.113.20");
    assert.equal(r.status, 401, why);
    assert.equal(r.headers.get("cache-control"), "no-store");
    bodies.add(await r.text());
  }
  assert.equal(bodies.size, 1, "one body for every failure");
});

test("authenticated but the lead store cannot be read: 503, never 200 with an empty list", async () => {
  const { signPull } = await import("./company-os-export");
  const r = await get("?limit=50", signPull(process.env.COMPANYOS_PULL_SECRET!, "", "50", now()), "203.0.113.21");
  assert.equal(r.status, 503);
  assert.equal(r.headers.get("cache-control"), "no-store");
  assert.deepEqual(await r.json(), { error: "lead_store_unavailable" });
});

test("authenticated with a bad cursor or limit: 400 (authentication is decided first)", async () => {
  const { signPull } = await import("./company-os-export");
  const s = process.env.COMPANYOS_PULL_SECRET!;
  assert.equal((await get("?after=nonsense&limit=50", signPull(s, "nonsense", "50", now()), "203.0.113.22")).status, 400);
  assert.equal((await get("?limit=51", signPull(s, "", "51", now()), "203.0.113.22")).status, 400);
  // the same bad query without credentials never reaches validation
  assert.equal((await get("?after=nonsense&limit=51", null, "203.0.113.23")).status, 401);
});

test("repeated failed authentication from one address is limited with 429", async () => {
  let last = 0;
  for (let i = 0; i < 15; i++) last = (await get("?limit=50", "t=1,v1=" + "0".repeat(64), "203.0.113.99")).status;
  assert.equal(last, 429);
});
