import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLiteralIp, resolveClientIp, UNATTRIBUTED } from "./client-ip";

const SECRET = "edge-secret-0123456789abcdef"; // gitleaks:allow
const h = (o: Record<string, string>) => ({ get: (n: string) => o[n.toLowerCase()] ?? null });

test("a spoofed CF-Connecting-IP is ignored when no edge secret is configured", () => {
  const r = resolveClientIp(h({ "cf-connecting-ip": "203.0.113.9" }), {});
  assert.deepEqual(r, { ip: UNATTRIBUTED, source: "unattributed" });
});

test("a spoofed CF-Connecting-IP is ignored when the secret header is missing or wrong", () => {
  const env = { BFF_EDGE_SECRET: SECRET };
  assert.equal(resolveClientIp(h({ "cf-connecting-ip": "203.0.113.9" }), env).source, "unattributed");
  assert.equal(resolveClientIp(h({ "cf-connecting-ip": "203.0.113.9", "x-cloudflare-secret": "wrong" }), env).source, "unattributed");
  assert.equal(resolveClientIp(h({ "cf-connecting-ip": "203.0.113.9", "x-cloudflare-secret": SECRET + "x" }), env).source, "unattributed");
  assert.equal(resolveClientIp(h({ "cf-connecting-ip": "203.0.113.9", "x-cloudflare-secret": SECRET.slice(0, -1) }), env).source, "unattributed");
});

test("a short or empty configured secret is treated as not configured (an empty header can never match)", () => {
  assert.equal(resolveClientIp(h({ "cf-connecting-ip": "203.0.113.9", "x-cloudflare-secret": "" }), { BFF_EDGE_SECRET: "" }).source, "unattributed");
  assert.equal(resolveClientIp(h({ "cf-connecting-ip": "203.0.113.9", "x-cloudflare-secret": "short" }), { BFF_EDGE_SECRET: "short" }).source, "unattributed");
});

test("CF-Connecting-IP is trusted with the matching secret, and canonicalised", () => {
  const env = { BFF_EDGE_SECRET: SECRET };
  assert.deepEqual(resolveClientIp(h({ "cf-connecting-ip": "203.0.113.9", "x-cloudflare-secret": SECRET }), env), { ip: "203.0.113.9", source: "cloudflare" });
  assert.equal(resolveClientIp(h({ "cf-connecting-ip": "2001:DB8::1", "x-cloudflare-secret": SECRET }), env).ip, "2001:db8:0:0:0:0:0:1");
});

test("with a valid secret but an invalid CF-Connecting-IP, the value is not used as a key", () => {
  const env = { BFF_EDGE_SECRET: SECRET };
  for (const bad of ["", " ", "not-an-ip", "203.0.113.9, 198.51.100.1", "999.1.1.1", "203.0.113.9\n198.51.100.1", "1.2.3", "a".repeat(5000)]) {
    const r = resolveClientIp(h({ "cf-connecting-ip": bad, "x-cloudflare-secret": SECRET }), env);
    assert.equal(r.source, "unattributed", JSON.stringify(bad.slice(0, 30)));
    assert.equal(r.ip, UNATTRIBUTED);
  }
});

test("X-Forwarded-For is never used, on or off Vercel", () => {
  assert.equal(resolveClientIp(h({ "x-forwarded-for": "203.0.113.9" }), {}).source, "unattributed");
  assert.equal(resolveClientIp(h({ "x-forwarded-for": "203.0.113.9" }), { VERCEL: "1" }).source, "unattributed");
  assert.equal(resolveClientIp(h({ "x-forwarded-for": "203.0.113.9", "cf-connecting-ip": "198.51.100.1" }), { VERCEL: "1" }).source, "unattributed");
});

test("platform headers are used only on Vercel, x-vercel-forwarded-for first, and only when a literal IP", () => {
  assert.equal(resolveClientIp(h({ "x-vercel-forwarded-for": "203.0.113.9", "x-real-ip": "198.51.100.1" }), {}).source, "unattributed");
  assert.deepEqual(resolveClientIp(h({ "x-vercel-forwarded-for": "203.0.113.9", "x-real-ip": "198.51.100.1" }), { VERCEL: "1" }), { ip: "203.0.113.9", source: "platform" });
  assert.equal(resolveClientIp(h({ "x-real-ip": "198.51.100.1" }), { VERCEL: "1" }).ip, "198.51.100.1");
  assert.equal(resolveClientIp(h({ "x-vercel-forwarded-for": "bogus", "x-real-ip": "198.51.100.1" }), { VERCEL: "1" }).ip, "198.51.100.1");
  assert.equal(resolveClientIp(h({ "x-vercel-forwarded-for": "bogus" }), { VERCEL: "1" }).source, "unattributed");
});

test("the trusted Cloudflare path wins over platform headers; a failed secret falls back to the platform, not to the spoofed header", () => {
  const env = { BFF_EDGE_SECRET: SECRET, VERCEL: "1" };
  assert.equal(resolveClientIp(h({ "cf-connecting-ip": "203.0.113.9", "x-cloudflare-secret": SECRET, "x-real-ip": "198.51.100.1" }), env).ip, "203.0.113.9");
  const spoof = resolveClientIp(h({ "cf-connecting-ip": "203.0.113.9", "x-cloudflare-secret": "nope", "x-real-ip": "198.51.100.1" }), env);
  assert.deepEqual(spoof, { ip: "198.51.100.1", source: "platform" });
});

test("rotating spoofed addresses all land in the same bucket when untrusted", () => {
  const seen = new Set<string>();
  for (let i = 1; i < 200; i++) seen.add(resolveClientIp(h({ "cf-connecting-ip": `203.0.113.${i % 250}` }), {}).ip);
  assert.deepEqual([...seen], [UNATTRIBUTED]);
});

test("parseLiteralIp accepts literal addresses and canonicalises one host to one string", () => {
  assert.equal(parseLiteralIp("0.0.0.0"), "0.0.0.0");
  assert.equal(parseLiteralIp("255.255.255.255"), "255.255.255.255");
  assert.equal(parseLiteralIp(" 203.0.113.9 "), "203.0.113.9");
  assert.equal(parseLiteralIp("::1"), "0:0:0:0:0:0:0:1");
  assert.equal(parseLiteralIp("::"), "0:0:0:0:0:0:0:0");
  assert.equal(parseLiteralIp("2001:db8::1"), parseLiteralIp("2001:0db8:0:0:0:0:0:0001"));
  assert.equal(parseLiteralIp("2001:db8::1"), parseLiteralIp("2001:DB8:0:0::1"));
  assert.equal(parseLiteralIp("fe80:0:0:0:1:2:3:4"), "fe80:0:0:0:1:2:3:4");
  assert.equal(parseLiteralIp("1:2:3:4:5:6:7::"), "1:2:3:4:5:6:7:0");
});

test("an IPv4-mapped IPv6 address and the IPv4 address are the same host", () => {
  assert.equal(parseLiteralIp("::ffff:203.0.113.9"), "203.0.113.9");
  assert.equal(parseLiteralIp("::FFFF:cb00:7109"), "203.0.113.9");
  assert.equal(parseLiteralIp("0:0:0:0:0:ffff:203.0.113.9"), "203.0.113.9");
  assert.equal(parseLiteralIp("64:ff9b::203.0.113.9"), "64:ff9b:0:0:0:0:cb00:7109");
});

test("parseLiteralIp rejects everything that is not exactly one address", () => {
  const bad = [
    "", " ", "unknown", "localhost", "203.0.113", "203.0.113.9.1", "203.0.113.256", "203.0.113.09", "203.0.113.9/24",
    "203.0.113.9:443", "[2001:db8::1]", "2001:db8::1%eth0", "2001:db8:::1", "1::2::3", ":1:2:3:4:5:6:7", "1:2:3:4:5:6:7",
    "1:2:3:4:5:6:7:8:9", "12345::1", "g::1", "::1.2.3", "1:2:3:4:5:6:7::8", "203.0.113.9, 198.51.100.1", "203.0.113.9\n198.51.100.1",
    "a".repeat(46), "::ffff:999.1.1.1", "1:2:3:4:5:6:1.2.3.4:5",
  ];
  for (const b of bad) assert.equal(parseLiteralIp(b), null, JSON.stringify(b));
  assert.equal(parseLiteralIp(null), null);
  assert.equal(parseLiteralIp(undefined), null);
});
