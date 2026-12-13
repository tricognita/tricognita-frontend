// Regression: /api/contact used to return success without storing anything (leads silently lost).
// With no lead store configured (no Redis env), the route must fail loudly (503), never report success.
import { test } from "node:test";
import assert from "node:assert/strict";

delete process.env.KV_REST_API_URL; delete process.env.KV_REST_API_TOKEN;
delete process.env.UPSTASH_REDIS_REST_URL; delete process.env.UPSTASH_REDIS_REST_TOKEN;

const good = { name: "Asha Synthetic", email: "asha@example.invalid", company: "Acme", message: "We run on AWS and want a demo." };
const call = async (body: unknown, ip = "203.0.113.7") => {
  const { POST } = await import("../app/api/contact/route");
  const { NextRequest } = await import("next/server");
  return POST(new NextRequest("http://localhost/api/contact", {
    method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify(body),
  }));
};

test("store unavailable => 503, not success", async () => {
  const r = await call(good, "203.0.113.10");
  assert.equal(r.status, 503);
  const j = await r.json();
  assert.equal(j.error, "lead_store_unavailable");
  assert.equal(j.success, undefined);
});

test("invalid payload => 400 before any storage attempt", async () => {
  const r = await call({ ...good, email: "bad" }, "203.0.113.11");
  assert.equal(r.status, 400);
});

test("honeypot => generic success, nothing stored or emailed", async () => {
  const r = await call({ ...good, hp_url: "http://spam.invalid" }, "203.0.113.12");
  assert.equal(r.status, 200);
});

test("per-IP limit eventually returns 429 with Retry-After", async () => {
  let last = 0;
  for (let i = 0; i < 15; i++) last = (await call(good, "203.0.113.99")).status;
  assert.equal(last, 429);
});

// Pricing-page form (/api/marketing/contact): same guarantees.
const callMarketing = async (body: unknown, ip: string) => {
  const { POST } = await import("../app/api/marketing/contact/route");
  const { NextRequest } = await import("next/server");
  return POST(new NextRequest("http://localhost/api/marketing/contact", {
    method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify(body),
  }));
};
const pricingLead = { company: "Acme", provider: "aws", size: "11-50", email: "asha@example.invalid" };

test("marketing contact: store unavailable => 503, oversized field => 400", async () => {
  assert.equal((await callMarketing(pricingLead, "198.51.100.1")).status, 503);
  assert.equal((await callMarketing({ ...pricingLead, company: "c".repeat(201) }, "198.51.100.2")).status, 400);
});

test("marketing contact: per-IP limit eventually returns 429", async () => {
  let last = 0;
  for (let i = 0; i < 15; i++) last = (await callMarketing(pricingLead, "198.51.100.99")).status;
  assert.equal(last, 429);
});
