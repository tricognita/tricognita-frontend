/**
 * Upstream path guard: a request value must never change which Go API endpoint the BFF calls.
 * Covers the helper, the check inside callUpstream (authentication first, upstream never called
 * on a bad path), and a source scan so a new proxy route cannot interpolate a param unguarded.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

import {
  MAX_UPSTREAM_SEGMENT,
  invalidPathParam,
  isSafeUpstreamPath,
  upstreamSegment,
  upstreamSegments,
} from "./upstream-path";
import type { UpstreamDeps } from "./bff-upstream";

const ROOT = process.cwd();

// bff-upstream -> lib/env imports Next's `server-only` guard, which throws outside a React server context
// (that is why no other unit test imports it). Neutralise the guard for this test file only; production
// imports are untouched.
const nodeRequire = createRequire(join(ROOT, "package.json"));
const serverOnly = nodeRequire.resolve("server-only");
nodeRequire.cache[serverOnly] = { id: serverOnly, filename: serverOnly, loaded: true, exports: {}, children: [], paths: [] } as unknown as NodeModule;
const { callUpstream } = nodeRequire("./lib/bff-upstream.ts") as typeof import("./bff-upstream");
const UUID = "0b9d2c5e-6f43-4b8a-9d10-7a1f3e2c4b55";

// ── upstreamSegment ──────────────────────────────────────────────────────────

test("upstreamSegment keeps the ids the product really uses as one segment", () => {
  for (const ok of ["TC-DATA-02", "CIS-1.4", UUID, "a1b2c3", "azure.storage.require_https", "..."]) {
    assert.equal(upstreamSegment(ok), encodeURIComponent(ok), ok);
  }
});

test("upstreamSegment rejects dot segments, separators, control characters and empty values", () => {
  const bad: Array<string | null | undefined> = [
    "", ".", "..", undefined, null,
    "../../dspm/assets", "a/b", "/", "a\\b", "..\\..\\x",
    "a\u0000b", "a\nb", "a\rb", "a\u007fb",
    "x".repeat(MAX_UPSTREAM_SEGMENT + 1),
    "\ud800", // lone surrogate: encodeURIComponent would throw
  ];
  for (const raw of bad) assert.equal(upstreamSegment(raw), null, JSON.stringify(raw));
});

test("upstreamSegment percent-encodes what it accepts, so ?, # and % cannot alter the URL", () => {
  assert.equal(upstreamSegment("x?y#z"), "x%3Fy%23z");
  assert.equal(upstreamSegment("%2e%2e"), "%252e%252e");
  assert.equal(upstreamSegment("a b"), "a%20b");
  assert.equal(upstreamSegment("é"), "%C3%A9");
  assert.equal(upstreamSegment("x".repeat(MAX_UPSTREAM_SEGMENT))!.length, MAX_UPSTREAM_SEGMENT);
});

test("an accepted segment never changes the resolved upstream path", () => {
  for (const raw of ["x?y", "%2e%2e", "...", "a#b", "a b", "é", "TC-IAM-04"]) {
    const seg = upstreamSegment(raw)!;
    const url = new URL(`http://api.invalid/api/controls/${seg}/history?x=1`);
    assert.equal(url.pathname, `/api/controls/${seg}/history`, raw);
    assert.equal(url.pathname.split("/").length, 5, `${raw} must stay one segment`);
  }
});

test("upstreamSegments validates every catch-all segment", () => {
  assert.deepEqual(upstreamSegments(["report", "eu-ai-act"]), ["report", "eu-ai-act"]);
  assert.deepEqual(upstreamSegments(undefined), []);
  assert.deepEqual(upstreamSegments([]), []);
  assert.equal(upstreamSegments(["report", ".."]), null);
  assert.equal(upstreamSegments([".."]), null);
  assert.equal(upstreamSegments(["report/../../dspm"]), null);
  assert.equal(upstreamSegments(["ok", ""]), null);
});

// ── isSafeUpstreamPath ───────────────────────────────────────────────────────

test("isSafeUpstreamPath accepts the paths the BFF really builds", () => {
  for (const ok of [
    "/api/controls",
    "/api/controls/TC-DATA-02/history?limit=20&cursor=a..b",
    `/api/remediation/${UUID}/approve`,
    `/api/remediation/manual/${UUID}/verify`,
    `/api/reports/${UUID}/download?format=csv`,
    "/api/remediation/actions/azure.storage.require_https",
    "/api/guard/",
    "/api/guard/policies",
    "/api/controls?path=../x",
  ]) assert.equal(isSafeUpstreamPath(ok), true, ok);
});

test("isSafeUpstreamPath rejects traversal, encoded separators and malformed paths", () => {
  for (const bad of [
    "/api/controls/../x",
    "/api/controls/./x",
    "/api/controls/%2e%2e/history",
    "/api/controls/%2E%2E",
    "/api/controls/%2e/x",
    "/api/guard/%2e%2e/dspm/assets",
    "/api/aria/jobs/..",
    "/api/a/..%2Fb",
    "/api/a%2Fb",
    "/api/a%5Cb",
    "/api/a\\b",
    "/api/x%00",
    "/api/x\u0000y",
    "/api/x/%zz",
    "//evil.example/api/x",
    "api/x",
    "",
  ]) assert.equal(isSafeUpstreamPath(bad), false, JSON.stringify(bad));
});

// ── callUpstream: authentication first, then the path net, upstream never called on a bad path ──

function deps(over: Partial<UpstreamDeps> = {}): UpstreamDeps & { calls: { fetch: string[]; mint: number } } {
  const calls = { fetch: [] as string[], mint: 0 };
  return {
    getSession: async () => ({ email: "a@example.test", tenantId: "alpha", role: "SECOPS" }),
    secret: () => ({ secret: "x".repeat(32) }),
    mintToken: async () => { calls.mint++; return "token"; },
    fetch: (async (url: string | URL | Request) => { calls.fetch.push(String(url)); return Response.json({ ok: true }); }) as typeof fetch,
    goApi: "http://api.invalid",
    ...over,
    calls,
  } as UpstreamDeps & { calls: { fetch: string[]; mint: number } };
}

test("callUpstream answers 401 before looking at the path, so an anonymous caller learns nothing about validation", async () => {
  const d = deps({ getSession: async () => null });
  const res = await callUpstream({ path: "/api/controls/../x" }, d);
  assert.equal(res.status, 401);
  assert.equal(d.calls.fetch.length, 0);
});

test("callUpstream refuses a dot-segment or encoded-separator path with 400 and never mints a token or calls the API", async () => {
  for (const path of ["/api/aria/actions/../approve", "/api/credentials/test/%2e%2e", "/api/remediation/a%2Fb/approve", "/api/x/..%2F..%2Fdspm"]) {
    const d = deps();
    const res = await callUpstream({ path, method: "POST" }, d);
    assert.equal(res.status, 400, path);
    assert.equal(((await res.json()) as { error: string }).error, "invalid_path_parameter");
    assert.equal(d.calls.fetch.length, 0, path);
    assert.equal(d.calls.mint, 0, path);
  }
});

test("callUpstream still forwards a valid path exactly as built", async () => {
  const d = deps();
  const res = await callUpstream({ path: `/api/aria/actions/${UUID}/approve`, method: "POST" }, d);
  assert.equal(res.status, 200);
  assert.deepEqual(d.calls.fetch, [`http://api.invalid/api/aria/actions/${UUID}/approve`]);
});

test("a route's own precheck still wins over the path net", async () => {
  const d = deps();
  const res = await callUpstream({ path: "/api/x/..", precheck: () => Response.json({ error: "invalid_id" }, { status: 404 }) }, d);
  assert.equal(res.status, 404);
  assert.equal(d.calls.fetch.length, 0);
});

test("invalidPathParam is a 400 with a stable error code", async () => {
  const res = invalidPathParam();
  assert.equal(res.status, 400);
  assert.equal(((await res.json()) as { error: string }).error, "invalid_path_parameter");
});

// ── source scan: no proxy route may build an upstream URL from a request value unguarded ──

function routeFiles(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) routeFiles(p, out);
    else if (e.name === "route.ts") out.push(p);
  }
  return out;
}

test("every route that fetches the upstream directly with a dynamic param uses upstreamSegment(s)", () => {
  const offenders: string[] = [];
  for (const f of routeFiles(join(ROOT, "app", "api"))) {
    const rel = f.slice(ROOT.length + 1);
    if (!rel.includes("[")) continue; // no dynamic segment
    const src = readFileSync(f, "utf8");
    if (!src.includes("GO_API")) continue; // goes through callUpstream or the remediation proxy (checked below)
    if (!/upstreamSegments?\(/.test(src)) offenders.push(rel);
  }
  assert.deepEqual(offenders, [], "these routes fetch the Go API with a request-derived path but never call upstreamSegment()");
});

test("no route interpolates a raw route param into a Go API URL", () => {
  const offenders: string[] = [];
  for (const f of routeFiles(join(ROOT, "app", "api"))) {
    const src = readFileSync(f, "utf8");
    if (/\$\{GO_API\}[^`\n]*\$\{(id|controlId|action|verb|path|endpoint)\}/.test(src)) offenders.push(f.slice(ROOT.length + 1));
  }
  assert.deepEqual(offenders, []);
});

test("the shared proxy helpers keep their path net", () => {
  const upstream = readFileSync(join(ROOT, "lib", "bff-upstream.ts"), "utf8");
  assert.ok(upstream.includes("isSafeUpstreamPath(call.path)"), "callUpstream must check the path it is about to fetch");
  const remediation = readFileSync(join(ROOT, "app", "api", "remediation", "route.ts"), "utf8");
  assert.ok(remediation.includes("isSafeUpstreamPath(upstreamPath)"), "the remediation proxy must check the path it is about to fetch");
});
