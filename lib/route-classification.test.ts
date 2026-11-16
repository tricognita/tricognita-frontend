import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { apiRequiredRoles, isPlatformOnlyApi, roleMayCallApi } from "./api-authz";

// Golden table of how every real BFF route is classified. A new route, or a change that loosens one, fails here and must
// be reviewed. Regenerate deliberately: the table is lib/contracts/api-route-classification.tsv.
const ROOT = join(__dirname, "..");
const API = join(ROOT, "app/api");

function routeFiles(d: string, out: string[] = []): string[] {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    if (statSync(p).isDirectory()) routeFiles(p, out);
    else if (n === "route.ts") out.push(p);
  }
  return out;
}
function pathOf(f: string): string {
  const p = "/api/" + f.slice(API.length + 1).replace(/\/?route\.ts$/, "");
  return p.replace(/\/\[\[\.\.\.[^\]]+\]\]/g, "/x/y").replace(/\/\[\.\.\.[^\]]+\]/g, "/x/y").replace(/\[[^\]]+\]/g, "x").replace(/\/$/, "");
}
const show = (v: unknown) => (Array.isArray(v) ? (v.length > 4 ? `roles(${v.length})` : v.join("|")) : String(v));

test("every real route is classified exactly as the reviewed table says", () => {
  const now = routeFiles(API).map((f) => {
    const p = pathOf(f);
    return `${p}\tGET=${show(apiRequiredRoles(p, "GET"))}\tPOST=${show(apiRequiredRoles(p, "POST"))}${isPlatformOnlyApi(p) ? "\tPLATFORM" : ""}`;
  }).sort((a, b) => a.split("\t")[0].localeCompare(b.split("\t")[0]));
  const golden = readFileSync(join(ROOT, "lib/contracts/api-route-classification.tsv"), "utf8").trim().split("\n");
  assert.deepEqual(now, golden);
});

test("only the reviewed set of routes is public, and none of them is platform-only", () => {
  const pub = routeFiles(API).map(pathOf).filter((p) => apiRequiredRoles(p, "GET") === "public").sort();
  assert.deepEqual(pub, [
    "/api/auth/login", "/api/auth/logout", "/api/auth/refresh", "/api/auth/register",
    "/api/contact", "/api/healthz", "/api/integrations/company-os/leads", "/api/leads", "/api/marketing/contact",
  ]);
  for (const p of pub) assert.equal(isPlatformOnlyApi(p), false, p);
});

test("a path that only shares leading characters with a listed route is not covered by it", () => {
  // The list entry covers the route and what is beneath it, never a sibling name.
  for (const sibling of ["/api/exporter", "/api/export2", "/api/usagex", "/api/email-logsx", "/api/admin/leadsx", "/api/auth/usersx", "/api/api-keysx", "/api/leadsx", "/api/healthzx", "/api/contactx"]) {
    assert.equal(apiRequiredRoles(sibling, "GET"), "deny", sibling);
    assert.equal(roleMayCallApi("ADMIN", sibling, "GET"), false, sibling);
  }
  // ...while real sub-paths and query-bearing forms of listed routes are still covered.
  assert.deepEqual(apiRequiredRoles("/api/auth/users/abc", "GET"), ["ADMIN"]);
  assert.equal(apiRequiredRoles("/api/healthz", "GET"), "public");
});

test("/api/guard: only the five reviewed sub-paths are reachable; the bare path and unlisted children fail closed", () => {
  assert.equal(apiRequiredRoles("/api/guard", "GET"), "deny");
  assert.equal(apiRequiredRoles("/api/guard/other", "GET"), "deny");
  assert.equal(apiRequiredRoles("/api/guard/x/y", "GET"), "deny");
  for (const p of ["/api/guard/stats", "/api/guard/interactions", "/api/guard/report"]) assert.notEqual(apiRequiredRoles(p, "GET"), "deny", p);
  for (const p of ["/api/guard/policies", "/api/guard/proxy"]) assert.notEqual(apiRequiredRoles(p, "POST"), "deny", p);
  assert.equal(roleMayCallApi("VIEWER", "/api/guard", "GET"), false);
  assert.equal(roleMayCallApi(null, "/api/guard/stats", "GET"), false);
});

test("platform-only routes are refused to every customer role by the shared decision, and the tenant gate is separate", () => {
  for (const p of ["/api/admin/leads", "/api/organizations", "/api/datasets", "/api/system-health", "/api/system-health/e2e", "/api/email-logs", "/api/export"]) {
    assert.equal(isPlatformOnlyApi(p), true, p);
  }
  // The role decision alone is not enough for these; middleware adds the tenant check (spec 37 proves it end to end).
  assert.equal(isPlatformOnlyApi("/api/exporter"), false);
});
