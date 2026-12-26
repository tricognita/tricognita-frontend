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

const READS = ["graph", "attack-paths", "ciem", "cwpp", "kspm", "dspm", "vulnerabilities", "threats", "cdr", "cnapp/summary",
  "inventory/snapshots", "inventory/at", "inventory/changes", "package-vulnerabilities", "package-vulnerabilities/export",
  "containers", `containers/${"a".repeat(32)}`];
const run = async (m: "GET" | "POST", slug: string[], init?: RequestInit) =>
  (await load())[m](new Request("http://bff.invalid/api/cloud/x?limit=5", init), { params: Promise.resolve({ slug }) });

test("every listed read goes to exactly its own API path with its query, and the edge lets the same readers in", async () => {
  for (const p of READS) {
    calls.length = 0;
    assert.equal((await run("GET", p.split("/"))).status, 200, p);
    assert.equal(calls[0].path, `/api/cloud/${p}?limit=5`);
    assert.deepEqual(apiRequiredRoles(`/api/cloud/${p}`, "GET"), apiRequiredRoles("/api/cloud/resources", "GET"), p);
    assert.equal(roleMayCallApi(null, `/api/cloud/${p}`, "GET"), false, p);
  }
});

test("malformed, traversing and unlisted paths are 404 and never reach the API", async () => {
  calls.length = 0;
  for (const slug of [[".."], ["graph", ".."], ["..", "dspm", "assets"], ["cnapp/summary/.."], ["graph/../ciem"], ["graph\\x"], ["graph%2f"], ["Graph"], ["graph", ""], ["cdr", "events"], ["accounts"], ["containers", "x"], ["containers", "a".repeat(32), "x"], []]) {
    assert.equal((await run("GET", slug)).status, 404, `GET ${JSON.stringify(slug)}`);
  }
  for (const slug of [["graph"], ["cdr"], ["cdr", "events", ".."], ["scan"]]) {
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
