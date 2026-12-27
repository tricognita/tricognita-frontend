import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { apiRequiredRoles, roleMayCallApi } from "./api-authz";

// What the route hands to the shared proxy. callUpstream checks the session, then precheck, then the path net.
type Call = { path: string; method?: string; body?: string; precheck?: () => Response | null };
const calls: Call[] = [];
mock.module("@/lib/bff-upstream", {
  namedExports: { callUpstream: async (c: Call) => c.precheck?.() ?? (calls.push(c), Response.json({ ok: true })) },
});
const load = () => import("../app/api/cloud/[...slug]/route");

const CHANGE_ID = "11111111-1111-4111-8111-111111111111";
const READS = ["graph", "attack-paths", "ciem", "cwpp", "kspm", "dspm", "vulnerabilities", "threats", "cdr", "cnapp/summary",
  "inventory/snapshots", "inventory/at", "inventory/changes", `inventory/changes/${CHANGE_ID}/who`,
  "package-vulnerabilities", "package-vulnerabilities/export", "containers", `containers/${"a".repeat(32)}`];
const run = async (m: "GET" | "POST", slug: string[], init?: RequestInit, query = "?limit=5") =>
  (await load())[m](new Request(`http://bff.invalid/api/cloud/x${query}`, init), { params: Promise.resolve({ slug }) });

test("every listed read goes to exactly its own API path with its query, and the edge lets the same readers in", async () => {
  for (const p of READS) {
    calls.length = 0;
    assert.equal((await run("GET", p.split("/"))).status, 200, p);
    assert.equal(calls[0].path, `/api/cloud/${p}?limit=5`);
    assert.deepEqual(apiRequiredRoles(`/api/cloud/${p}`, "GET"), apiRequiredRoles("/api/cloud/resources", "GET"), p);
    assert.equal(roleMayCallApi(null, `/api/cloud/${p}`, "GET"), false, p);
  }
});

test("engine-coverage and package-vulnerabilities fix forward only allowed query params and match reader roles", async () => {
  calls.length = 0;
  assert.equal((await run("GET", ["engine-coverage"], undefined, `?connection_id=${CHANGE_ID}&limit=5`)).status, 200);
  assert.equal(calls[0].path, `/api/cloud/engine-coverage?connection_id=${CHANGE_ID}`);
  assert.deepEqual(apiRequiredRoles("/api/cloud/engine-coverage", "GET"), apiRequiredRoles("/api/cloud/cnapp/summary", "GET"));

  calls.length = 0;
  const fix = `package-vulnerabilities/${CHANGE_ID}/fix`;
  assert.equal((await run("GET", fix.split("/"), undefined, "?ecosystem=npm&limit=5")).status, 200);
  assert.equal(calls[0].path, `/api/cloud/${fix}?ecosystem=npm`);
  assert.deepEqual(apiRequiredRoles(`/api/cloud/${fix}`, "GET"), apiRequiredRoles("/api/cloud/package-vulnerabilities", "GET"));

  calls.length = 0;
  assert.equal((await run("GET", ["engine-coverage"], undefined, "?connection_id=bad")).status, 400);
  assert.equal((await run("GET", fix.split("/"), undefined, "?ecosystem=cargo")).status, 400);
  assert.equal(calls.length, 0);
});

test("the problems list forwards only its own filters and refuses bad values before the API", async () => {
  calls.length = 0;
  assert.equal((await run("GET", ["problems"], undefined, "?source=code&limit=5&tenant_id=x")).status, 200);
  assert.equal(calls[0].path, "/api/cloud/problems?source=code&limit=5");
  assert.deepEqual(apiRequiredRoles("/api/cloud/problems", "GET"), apiRequiredRoles("/api/cloud/cnapp/summary", "GET"));
  calls.length = 0;
  assert.equal((await run("GET", ["problems"], undefined, "?source=other")).status, 400);
  assert.equal((await run("POST", ["problems"], { method: "POST", body: "{}" })).status, 404);
  assert.equal(calls.length, 0);
});

test("malformed, traversing and unlisted paths are 404 and never reach the API", async () => {
  calls.length = 0;
  for (const slug of [
    [".."], ["graph", ".."], ["..", "dspm", "assets"], ["cnapp/summary/.."], ["graph/../ciem"], ["graph\\x"], ["graph%2f"],
    ["Graph"], ["graph", ""], ["cdr", "events"], ["accounts"], ["containers", "x"], ["containers", "a".repeat(32), "x"],
    ["inventory", "changes", "not-a-uuid", "who"], ["inventory", "changes", CHANGE_ID], ["inventory", "changes", CHANGE_ID, "who", "extra"],
    ["package-vulnerabilities", "not-a-uuid", "fix"], ["package-vulnerabilities", CHANGE_ID, "fix", "extra"], [],
  ]) {
    assert.equal((await run("GET", slug)).status, 404, `GET ${JSON.stringify(slug)}`);
  }
  for (const slug of [
    ["graph"], ["cdr"], ["cdr", "events", ".."], ["scan"], ["engine-coverage"],
    ["inventory", "changes", CHANGE_ID, "who"], ["package-vulnerabilities", CHANGE_ID, "fix"],
  ]) {
    assert.equal((await run("POST", slug, { method: "POST", body: "{}" })).status, 404, `POST ${JSON.stringify(slug)}`);
  }
  assert.equal(calls.length, 0);
});

test("only operator roles may send runtime events; read-only roles may not", async () => {
  calls.length = 0;
  assert.equal((await run("POST", ["cdr", "events"], { method: "POST", body: "{\"a\":1}" })).status, 200);
  assert.deepEqual([calls[0].path, calls[0].method, calls[0].body], ["/api/cloud/cdr/events", "POST", "{\"a\":1}"]);
  assert.equal(roleMayCallApi("SECOPS", "/api/cloud/cdr/events", "POST"), true);
  for (const role of ["VIEWER", "AUDITOR", "CLIENT", null]) assert.equal(roleMayCallApi(role, "/api/cloud/cdr/events", "POST"), false, String(role));
});
