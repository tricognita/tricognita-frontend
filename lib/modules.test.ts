import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  CANONICAL_MODULES, MODULE_ROUTES, ADMIN_ONLY_MODULES, isCanonicalModule, validateModules, defaultModulesFor, routeModule, moduleAllowed,
} from "./modules";

// Pins the module contract shared with api/modules.go. The same digest is asserted in the Go repository
// (TestModules_ContractDigest): changing the list or the route map in one repository without the other fails CI there.
const CONTRACT_SHA256 = "a14a950fec1ec12dab3da6167b235f1135a47b7459702ec898f7c72f6fc93b17";

test("module contract digest matches the Go API's", () => {
  const body = JSON.stringify({ modules: CANONICAL_MODULES, routes: MODULE_ROUTES });
  assert.equal(createHash("sha256").update(body).digest("hex"), CONTRACT_SHA256);
});

test("canonical list: no empty, padded or duplicate identifiers; every route maps to a canonical module", () => {
  const seen = new Set<string>();
  for (const m of CANONICAL_MODULES) {
    assert.ok(m && m === m.trim() && !seen.has(m), m);
    seen.add(m);
  }
  for (const [prefix, m] of MODULE_ROUTES) {
    assert.ok(prefix.startsWith("/"), prefix);
    assert.ok(isCanonicalModule(m), `${prefix} -> ${m}`);
  }
});

test("validateModules rejects unknown, duplicate and non-array input; accepts an empty list", () => {
  assert.equal(validateModules(["Overview", "Findings"]), null);
  assert.equal(validateModules([]), null);
  for (const bad of [["overview"], ["Findings", "Findings"], ["Nope"], [""], [" Overview"], [1], "Overview", null, undefined, { 0: "Overview" }]) {
    assert.notEqual(validateModules(bad as unknown), null, JSON.stringify(bad));
  }
});

test("defaults: ADMIN gets every module, other roles everything except the administrative ones", () => {
  assert.equal(defaultModulesFor("ADMIN").length, CANONICAL_MODULES.length);
  for (const role of ["VIEWER", "SECOPS", "AUDITOR", "CLOUD_ENGINEER"]) {
    for (const m of defaultModulesFor(role)) assert.ok(!ADMIN_ONLY_MODULES.includes(m), `${role} ${m}`);
  }
});

test("routeModule: longest prefix on a segment boundary; unrelated and look-alike paths are not gated", () => {
  const cases: Record<string, string | null> = {
    "/api/aria/incidents": "ARIA Console", "/api/audit-trail": "Audit Trail", "/api/audit-trail/export": "Audit Trail",
    "/api/audit/events": "Audit Trail", "/api/audit/client-event": null, "/api/audit/client-eventX": "Audit Trail", "/api/findings": "Findings", "/api/findings/abc": "Findings", "/api/cloud-accounts": null,
    "/api/cloud/status": null, "/api/cloud/cwpp": "Findings", "/api/cloud/cnapp/summary": "Findings", "/api/cloud/attack-paths": "Attack Graph", "/api/api-keys": null, "/api/alert-deliveries": null, "/api/reports/123": "Overview", "/api/auth/me": null, "/api/sessions": null,
    "/api/internal/identity": null, "/api/arias": null, "/api/findingsX": null, "/api/platform/tenants": null, "/healthz": null,
  };
  for (const [path, want] of Object.entries(cases)) assert.equal(routeModule(path), want, path);
});

test("moduleAllowed: ADMIN unrestricted; no stored list grants a non-ADMIN nothing; an explicit list decides", () => {
  const list = ["Findings", "Overview"];
  assert.equal(moduleAllowed("ADMIN", null, "Settings"), true);
  assert.equal(moduleAllowed("ADMIN", list, "Settings"), true);
  assert.equal(moduleAllowed("VIEWER", null, "Findings"), false);
  assert.equal(moduleAllowed("VIEWER", undefined, "Findings"), false);
  assert.equal(moduleAllowed("VIEWER", [], "Findings"), false);
  assert.equal(moduleAllowed("VIEWER", list, "Findings"), true);
  assert.equal(moduleAllowed("VIEWER", list, "ARIA Console"), false);
  assert.equal(moduleAllowed("VIEWER", null, null), true);
});
