/**
 * Authorization hardening (design-review readiness).
 *
 * Pins the fixes for four confirmed weaknesses:
 *   1. alert-route mutations were open to read-only roles;
 *   2. /api/aria/* E2 reads were open to any signed-in role;
 *   3. legacy E2 / autonomous / FinOps / internal-operations pages were
 *      default-allow for signed-in roles;
 *   4. there was no deny-by-default role for a future design reviewer.
 * The policy modules are dependency-free, so these run under node --test.
 * middleware.ts enforces both, and the Go API decides independently.
 */
import { canDo } from "./rbac";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { Role } from "./auth";
import { apiRequiredRoles, DESIGNER_API, MUTATION_POLICY, roleMayCallApi } from "./api-authz";
import { DESIGNER_ROUTES, INTERNAL_ROLES, isRoleAllowed, ROLE_ROUTES } from "./dashboard-authz";

const ROOT = process.cwd();
const MUTATIONS = ["POST", "PUT", "PATCH", "DELETE"];
const LOW: Role[] = ["VIEWER", "AUDITOR", "CLIENT"];
const E2_READERS: Role[] = ["ADMIN", "SECOPS", "SOC_LEAD", "DEVSECOPS", "RED_TEAMER", "FINOPS_ANALYST", "CLOUD_ENGINEER"];

/** Every real /api/aria/* route, from the filesystem, with [params] filled in. */
function ariaRoutes(): string[] {
  const out: string[] = [];
  const walk = (dir: string, base: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(dir, e.name), `${base}/${e.name.replace(/^\[.*\]$/, "x")}`);
      else if (e.name === "route.ts") out.push(base);
    }
  };
  walk(join(ROOT, "app", "api", "aria"), "/api/aria");
  return out.sort();
}

/** Legacy pages that expose E2, autonomous or FinOps content, or internal operations. */
const PROTECTED_PAGES = [
  "/dashboard/aria",
  "/dashboard/executive",
  "/dashboard/plan",
  "/dashboard/attack-graph",
  "/dashboard/ai-security",
  "/dashboard/threat-intel",
  "/dashboard/finops-security",
  "/dashboard/incidents",
  "/dashboard/queue",
  "/dashboard/soc",
  "/dashboard/audit-trail-legacy",
  "/dashboard/datasets",
  "/dashboard/settings",
  "/dashboard/credentials",
  "/dashboard/users",
  "/dashboard/admin",
  "/dashboard/admin/platform",
  "/dashboard/alert-routes",
  "/dashboard/api-keys",
];

const DENIED_ACTIONS: [string, string][] = [
  ["POST", "/api/remediation"],
  ["POST", "/api/remediation/rem-1/execute"],
  ["POST", "/api/remediate"],
  ["POST", "/api/approvals"],
  ["POST", "/api/approvals/a-1/approve"],
  ["GET", "/api/credentials"],
  ["POST", "/api/credentials"],
  ["POST", "/api/scan"],
  ["POST", "/api/cloud/scan"],
  ["POST", "/api/aria/actions/x/approve"],
  ["POST", "/api/aria/finops/x/terminate"],
  ["POST", "/api/aria/config/healing-mode"],
];

// ── 1. Alert routes ────────────────────────────────────────────────────────

test("alert-route mutations need ADMIN or SECOPS; listing keeps its read policy", () => {
  for (const path of ["/api/alert-routes", "/api/alert-routes/r-1"]) {
    for (const m of MUTATIONS) {
      assert.deepEqual(apiRequiredRoles(path, m), ["ADMIN", "SECOPS"], `${m} ${path}`);
      for (const role of [...LOW, "DESIGNER", "SOC_LEAD", "DEVSECOPS", "CLOUD_ENGINEER", "RED_TEAMER", "FINOPS_ANALYST"] as Role[]) {
        assert.equal(roleMayCallApi(role, path, m), false, `${role} ${m} ${path}`);
      }
      assert.equal(roleMayCallApi("ADMIN", path, m), true);
      assert.equal(roleMayCallApi("SECOPS", path, m), true);
    }
  }
  assert.equal(apiRequiredRoles("/api/alert-routes", "GET"), "any", "listing kept its read policy");
});

test("AUD-15: /dashboard/admin/alert-routes allows ADMIN and SECOPS while keeping other admin pages ADMIN-only", () => {
  assert.equal(isRoleAllowed("/dashboard/admin/alert-routes", "ADMIN"), true);
  assert.equal(isRoleAllowed("/dashboard/admin/alert-routes", "SECOPS"), true);
  for (const role of [...LOW, "DESIGNER", "SOC_LEAD", "DEVSECOPS", "CLOUD_ENGINEER", "RED_TEAMER", "FINOPS_ANALYST"] as Role[]) {
    assert.equal(isRoleAllowed("/dashboard/admin/alert-routes", role), false, `${role} must not open alert routes`);
  }
  for (const p of ["/dashboard/admin/users", "/dashboard/admin/api-keys", "/dashboard/admin/settings"]) {
    assert.equal(isRoleAllowed(p, "SECOPS"), false, `SECOPS must not open ${p}`);
  }
});

// The Go API lives beside this app only in the monorepo; the standalone
// frontend repository skips this cross-check and the monorepo enforces it.
const GO_MAIN = join(ROOT, "..", "api", "main.go");
test("the Go API also requires OPERATOR to create alert routes", { skip: !existsSync(GO_MAIN) && "Go API source is not in this repository" }, () => {
  const go = readFileSync(GO_MAIN, "utf8");
  assert.ok(go.includes('mux.HandleFunc("/api/alert-routes", tierByMethod(TierAuto, TierOperator, handleAlertRoutes(db)))'), "Go lets the read tier create alert routes");
});

// ── 2. API keys ────────────────────────────────────────────────────────────

test("only ADMIN may create or delete API keys", () => {
  for (const path of ["/api/api-keys", "/api/api-keys/k-1"]) {
    for (const m of MUTATIONS) {
      assert.deepEqual(apiRequiredRoles(path, m), ["ADMIN"], `${m} ${path}`);
      for (const role of ["VIEWER", "AUDITOR", "CLIENT", "DESIGNER", "SECOPS", "SOC_LEAD", "DEVSECOPS"] as Role[]) {
        assert.equal(roleMayCallApi(role, path, m), false, `${role} ${m} ${path}`);
      }
      assert.equal(roleMayCallApi("ADMIN", path, m), true);
    }
  }
  // The reviewed set of mutating route families. Adding one is a decision, so it fails here until it is made on purpose.
  // 2026-11-15 (founder decision: cloud-account credential administration is ADMIN only): /api/credentials added,
  // with /api/credentials/test kept at the operator roles.
  // 2026-12-05 (Prowler integration contract section 4): /api/scans added; starting or cancelling a scan is ADMIN or SECOPS.
  // 2026-12-23: /api/remediation/{policies,kill-switch}, the Go writer roles; see api/remediation-governance.test.ts.
  // 2026-12-27: /api/compliance/custom-frameworks, ADMIN only like the Go writer.
  assert.deepEqual(MUTATION_POLICY.map((p) => p.prefix).sort(), ["/api/alert-deliveries", "/api/alert-routes", "/api/api-keys", "/api/code", "/api/code/github", "/api/code/license-policy", "/api/compliance/custom-frameworks", "/api/credentials", "/api/credentials/test", "/api/exceptions", "/api/remediation/actions", "/api/remediation/kill-switch", "/api/remediation/policies", "/api/reports", "/api/scans"]);
  assert.deepEqual(MUTATION_POLICY.find((p) => p.prefix === "/api/scans")?.roles, ["ADMIN", "SECOPS"], "no role beyond the Go writer roles");
});

// ── 2b. Starting or cancelling a scan (W2) ─────────────────────────────────

// Every role in lib/auth.ts ROLES (that module is server-only, so it cannot be imported here); the source check
// below fails if a role is added there without being classified here.
const ALL_ROLES: Role[] = ["ADMIN", "SECOPS", "AUDITOR", "VIEWER", "DEVSECOPS", "SOC_LEAD", "CLOUD_ENGINEER", "RED_TEAMER", "FINOPS_ANALYST", "CLIENT", "DESIGNER"];

test("ALL_ROLES matches lib/auth.ts ROLES", () => {
  const src = readFileSync(join(ROOT, "lib", "auth.ts"), "utf8");
  const m = src.match(/export const ROLES: Role\[\] = \[([^\]]*)\]/);
  assert.ok(m, "ROLES not found in lib/auth.ts");
  const roles = [...m![1].matchAll(/"([A-Z_]+)"/g)].map((x) => x[1]).sort();
  assert.deepEqual(roles, [...ALL_ROLES].sort());
});

test("starting or cancelling a scan is ADMIN and SECOPS only; every other role is refused; reading stays wide", () => {
  const ROLES = ALL_ROLES;
  const writers: Role[] = ["ADMIN", "SECOPS"];
  const others = ROLES.filter((r) => !writers.includes(r));
  assert.deepEqual([...others].sort(), ["AUDITOR", "CLIENT", "CLOUD_ENGINEER", "DESIGNER", "DEVSECOPS", "FINOPS_ANALYST", "RED_TEAMER", "SOC_LEAD", "VIEWER"]);
  for (const path of ["/api/scans", "/api/scans/s-1/cancel"]) {
    for (const m of MUTATIONS) {
      assert.deepEqual(apiRequiredRoles(path, m), ["ADMIN", "SECOPS"], `${m} ${path}`);
      for (const role of writers) assert.equal(roleMayCallApi(role, path, m), true, `${role} ${m} ${path}`);
      for (const role of others) assert.equal(roleMayCallApi(role, path, m), false, `${role} ${m} ${path}`);
    }
  }
  // reading scan history: every product role except the design-review account
  for (const role of ROLES.filter((r) => r !== "DESIGNER")) assert.equal(roleMayCallApi(role, "/api/scans", "GET"), true, role);
  assert.equal(roleMayCallApi("DESIGNER", "/api/scans", "GET"), false);
});

const GO_SCAN_API = join(ROOT, "..", "api", "scan_api.go");
test("the Go API grants scan writes to exactly ADMIN and SECOPS at OPERATOR with scan:execute", { skip: !existsSync(GO_SCAN_API) && "Go API source is not in this repository" }, () => {
  const scan = readFileSync(GO_SCAN_API, "utf8");
  assert.ok(scan.includes('var scanWriterRoles = map[string]bool{"ADMIN": true, "SECOPS": true}'), "Go writer roles changed: update MUTATION_POLICY on purpose");
  const go = readFileSync(join(ROOT, "..", "api", "main.go"), "utf8");
  assert.ok(go.includes('mux.HandleFunc("/api/scans", tierByMethod(TierAuto, TierOperator, func(w http.ResponseWriter, r *http.Request) {'), "scan create must stay at OPERATOR");
  assert.ok(/requireScope\(ScopeScanExecute, handleCreateScan\(db\)\)/.test(go) && /requireScope\(ScopeScanExecute, handleCancelScan\(db\)\)/.test(go), "create and cancel need scan:execute");
});

// ── 2a. Switching an automated fix on or off for the organisation ──────────

test("only ADMIN may switch an automated fix on or off; reading what is on stays with the remediation read surface", () => {
  for (const m of ["PUT", "DELETE"]) {
    assert.deepEqual(apiRequiredRoles("/api/remediation/actions/azure.storage.require_https", m), ["ADMIN"], m);
    for (const role of ["SECOPS", "SOC_LEAD", "DEVSECOPS", "CLOUD_ENGINEER", "AUDITOR", "VIEWER", "CLIENT", "DESIGNER"] as Role[]) {
      assert.equal(roleMayCallApi(role, "/api/remediation/actions/azure.storage.require_https", m), false, `${role} ${m}`);
    }
    assert.equal(roleMayCallApi("ADMIN", "/api/remediation/actions/azure.storage.require_https", m), true);
  }
  // asking for a fix (POST /api/remediation) is not widened by this entry
  assert.notDeepEqual(apiRequiredRoles("/api/remediation", "POST"), ["ADMIN"]);
});

// ── 2b. Reports: read widely, generate narrowly ────────────────────────────

test("any exportReports role may list and download a report; only the operator roles may generate one", () => {
  const OPERATORS: Role[] = ["ADMIN", "SECOPS", "SOC_LEAD", "DEVSECOPS", "CLOUD_ENGINEER"];
  for (const role of ["ADMIN", "SECOPS", "AUDITOR", "VIEWER", "DEVSECOPS", "SOC_LEAD", "CLOUD_ENGINEER", "RED_TEAMER", "FINOPS_ANALYST", "CLIENT"] as Role[]) {
    assert.equal(roleMayCallApi(role, "/api/reports", "GET"), true, `${role} list`);
    assert.equal(roleMayCallApi(role, "/api/reports/x/download", "GET"), true, `${role} download`);
    assert.equal(roleMayCallApi(role, "/api/reports", "POST"), OPERATORS.includes(role), `${role} generate`);
  }
  assert.deepEqual(apiRequiredRoles("/api/reports", "POST"), OPERATORS);
  // the operator set is exactly the roles that may run a verification: one population, not two
  for (const role of OPERATORS) assert.equal(canDo(role, "runVerification"), true, role);
  assert.equal(roleMayCallApi("DESIGNER", "/api/reports", "GET"), false, "DESIGNER has no report access");
});

// ── 3. E2 / ARIA internal routes ───────────────────────────────────────────

test("no /api/aria/* E2 route is reachable by VIEWER, AUDITOR, CLIENT or DESIGNER", () => {
  const routes = ariaRoutes();
  assert.ok(routes.length >= 15, `only ${routes.length} E2 routes found`);
  for (const path of routes) {
    const required = apiRequiredRoles(path);
    assert.ok(Array.isArray(required), `${path} is ${JSON.stringify(required)}, not role-gated`);
    for (const role of [...LOW, "DESIGNER"] as Role[]) {
      for (const m of ["GET", "POST"]) assert.equal(roleMayCallApi(role, path, m), false, `${role} ${m} ${path}`);
    }
  }
});

test("legitimate E2 readers keep their access; configuration stays ADMIN-only", () => {
  for (const path of ["/api/aria/status", "/api/aria/jobs/x", "/api/aria/graph", "/api/aria/audit-trail", "/api/aria/threat-intel", "/api/aria/finops/summary", "/api/aria/predictions"]) {
    for (const role of E2_READERS) assert.equal(roleMayCallApi(role, path), true, `${role} lost ${path}`);
  }
  assert.deepEqual(apiRequiredRoles("/api/aria/config/healing-mode", "POST"), ["ADMIN"]);
  assert.deepEqual(apiRequiredRoles("/api/aria/config/settings"), ["ADMIN"]);
});

// ── 4. Legacy dashboard pages (direct navigation) ──────────────────────────

test("protected legacy pages refuse direct navigation by VIEWER, AUDITOR, CLIENT and DESIGNER", () => {
  for (const page of PROTECTED_PAGES) {
    for (const role of [...LOW, "DESIGNER"] as Role[]) {
      assert.equal(isRoleAllowed(page, role), false, `${role} can open ${page}`);
      assert.equal(isRoleAllowed(`${page}/deep/link`, role), false, `${role} can open ${page}/deep/link`);
    }
  }
});

test("internal roles keep the legacy pages they had", () => {
  for (const page of ["/dashboard/executive", "/dashboard/plan", "/dashboard/attack-graph", "/dashboard/ai-security", "/dashboard/threat-intel", "/dashboard/finops-security", "/dashboard/incidents"]) {
    for (const role of INTERNAL_ROLES) assert.equal(isRoleAllowed(page, role), true, `${role} lost ${page}`);
  }
  for (const page of ["/dashboard/queue", "/dashboard/soc", "/dashboard/audit-trail-legacy", "/dashboard/aria"]) {
    for (const role of ["ADMIN", "SECOPS", "SOC_LEAD", "DEVSECOPS"] as Role[]) assert.equal(isRoleAllowed(page, role), true, `${role} lost ${page}`);
  }
  assert.equal(isRoleAllowed("/dashboard/datasets", "ADMIN"), true);
  assert.equal(isRoleAllowed("/dashboard/admin/platform", "ADMIN"), true);
});

test("customer roles keep the product dashboard", () => {
  for (const page of ["/dashboard", "/dashboard/overview", "/dashboard/controls", "/dashboard/findings", "/dashboard/remediation", "/dashboard/assurance", "/dashboard/reports/evidence", "/dashboard/cloud-accounts", "/dashboard/compliance"]) {
    for (const role of LOW) assert.equal(isRoleAllowed(page, role), true, `${role} lost ${page}`);
  }
  assert.equal(isRoleAllowed("/dashboard/audit-trail", "AUDITOR"), true);
  assert.equal(isRoleAllowed("/dashboard/findings-legacy", "CLIENT"), true, "findings-legacy shows no E2 content");
});

// ── Low-privilege roles: remediation, approvals, credentials, scans ───────

test("VIEWER, AUDITOR, CLIENT and DESIGNER cannot execute, approve, scan or reach credentials", () => {
  for (const role of [...LOW, "DESIGNER"] as Role[]) {
    for (const [m, path] of DENIED_ACTIONS) assert.equal(roleMayCallApi(role, path, m), false, `${role} ${m} ${path}`);
  }
  // SECOPS keeps the operational actions. Since 2026-11-15 (founder decision) connecting a cloud account is ADMIN only,
  // matching manageCloudAccounts; SECOPS still reads credentials metadata and tests a connection.
  // 2026-11-18 (P0 B): the fleet scan is platform-operator only; SECOPS is refused at the edge too.
  const adminOnly = (m: string, p: string) => p.includes("/aria/config") || (m === "POST" && (p === "/api/credentials" || p === "/api/scan"));
  for (const [m, path] of DENIED_ACTIONS.filter(([mm, p]) => !adminOnly(mm, p))) {
    assert.equal(roleMayCallApi("SECOPS", path, m), true, `SECOPS lost ${m} ${path}`);
  }
  assert.equal(roleMayCallApi("SECOPS", "/api/credentials", "POST"), false, "SECOPS must not connect a cloud account");
  assert.equal(roleMayCallApi("SECOPS", "/api/scan", "POST"), false, "SECOPS must not reach the platform-operator fleet scan");
  assert.equal(roleMayCallApi("SECOPS", "/api/credentials/test/c-1", "POST"), true, "SECOPS lost the connection test");
});

// ── DESIGNER ───────────────────────────────────────────────────────────────

test("DESIGNER is deny-by-default on pages and never equivalent to ADMIN", () => {
  const allowed = ["/dashboard", "/dashboard/overview", "/dashboard/controls/c-1", "/dashboard/findings", "/dashboard/remediation", "/dashboard/assurance/drift", "/dashboard/reports/monthly", "/dashboard/audit-trail", "/dashboard/cloud-accounts"];
  for (const p of allowed) assert.equal(isRoleAllowed(p, "DESIGNER"), true, p);
  const denied = ["/onboarding", "/dashboard/findings-legacy", "/dashboard/compliance", "/dashboard/exports", "/dashboard/services", "/dashboard/operations", "/dashboard/control-posture", "/dashboard/assurance-legacy", "/dashboard/guard", "/dashboard/dspm", "/dashboard/iac", "/dashboard/k8s", "/dashboard/zero-trust", "/dashboard/anything-new"];
  for (const p of denied) assert.equal(isRoleAllowed(p, "DESIGNER"), false, `DESIGNER can open ${p}`);
  // "/dashboard" is exact: it must not become a prefix that opens everything.
  assert.deepEqual(DESIGNER_ROUTES.filter((r) => r.exact).map((r) => r.path), ["/dashboard"]);
  for (const r of ROLE_ROUTES) {
    if (!r.allow.includes("VIEWER")) assert.equal(isRoleAllowed(r.prefix, "DESIGNER"), r.prefix === "/dashboard/audit-trail", `DESIGNER can open ${r.prefix}`);
  }
});

test("DESIGNER API access is its allowlist only: no admin, E2, mutation or any-role routes", () => {
  for (const [m, path] of [["GET", "/api/controls"], ["GET", "/api/findings"], ["GET", "/api/evidence"], ["GET", "/api/assurance/ledger"], ["GET", "/api/auth/me"], ["POST", "/api/auth/password"]]) {
    assert.equal(roleMayCallApi("DESIGNER", path, m), true, `${m} ${path}`);
  }
  for (const [m, path] of [
    ["POST", "/api/controls/c-1/verify"], ["DELETE", "/api/auth/account"], ["GET", "/api/auth/users"], ["POST", "/api/auth/users"],
    ["GET", "/api/api-keys"], ["GET", "/api/alert-routes"], ["GET", "/api/export"], ["GET", "/api/usage"], ["GET", "/api/notifications"],
    ["GET", "/api/audit-trail"], ["GET", "/api/cloud/resources"], ["GET", "/api/admin/leads"], ["GET", "/api/datasets"],
    ["GET", "/api/organizations"], ["POST", "/api/feedback"], ["GET", "/api/system-health"], ["GET", "/api/email-logs"],
  ]) {
    assert.equal(roleMayCallApi("DESIGNER", path, m), false, `DESIGNER ${m} ${path}`);
  }
  for (const d of DESIGNER_API) {
    for (const m of d.methods) if (m !== "GET") assert.ok(/^\/api\/(auth|telemetry|audit\/client-event)/.test(d.prefix), `DESIGNER may ${m} ${d.prefix}`);
  }
});

test("middleware enforces the method-aware decision", () => {
  const mw = readFileSync(join(ROOT, "middleware.ts"), "utf8");
  assert.ok(mw.includes("apiRequiredRoles(pathname, req.method)"), "middleware ignores the request method");
  assert.ok(mw.includes("!roleMayCallApi(session.role, pathname, req.method)"), "middleware does not use the shared decision");
  assert.ok(mw.includes("if (!isRoleAllowed(pathname, session.role))"), "middleware does not gate dashboard pages");
  const auth = readFileSync(join(ROOT, "lib", "auth.ts"), "utf8");
  assert.ok(auth.includes('export { isRoleAllowed } from "./dashboard-authz";'));
});

test("exceptions: every read role may list, only the manageExceptions roles may write, DESIGNER may only read", () => {
  for (const role of ["ADMIN", "SECOPS", "SOC_LEAD", "AUDITOR", "VIEWER", "CLIENT", "DEVSECOPS", "CLOUD_ENGINEER"]) {
    assert.equal(roleMayCallApi(role, "/api/exceptions", "GET"), true, `${role} GET`);
  }
  for (const m of ["POST", "DELETE"]) {
    for (const role of ["ADMIN", "SECOPS", "SOC_LEAD"]) assert.equal(roleMayCallApi(role, "/api/exceptions/x/approve", m), true, `${role} ${m}`);
    for (const role of ["AUDITOR", "VIEWER", "CLIENT", "DEVSECOPS", "CLOUD_ENGINEER", "DESIGNER"]) {
      assert.equal(roleMayCallApi(role, "/api/exceptions/x", m), false, `${role} ${m}`);
    }
  }
  assert.equal(roleMayCallApi("DESIGNER", "/api/exceptions", "GET"), true);
});
