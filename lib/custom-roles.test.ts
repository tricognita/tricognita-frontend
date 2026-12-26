import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { NextRequest } from "next/server";
import type { Role } from "./auth";
import { apiRequiredRoles, roleMayCallApi } from "./api-authz";
import { canDo, canUsePlan, type Capability } from "./rbac";
import { CUSTOM_ROLE_CAPABILITIES, customRoleAllows, parseHeldRole, type HeldRole } from "./custom-roles";
import contract from "./contracts/custom-role-contract.json";
import cases from "./contracts/custom-role-cases.json";

const nodeRequire = createRequire(join(process.cwd(), "package.json"));
const serverOnly = nodeRequire.resolve("server-only");
nodeRequire.cache[serverOnly] = { id: serverOnly, filename: serverOnly, loaded: true, exports: {}, children: [], paths: [] } as unknown as NodeModule;

test("the files shared with the Go API are the ones it was released with", () => {
  // The same digests are in the API repository (TestCustomRoles_SharedFilesArePinned).
  for (const [file, want] of [
    ["custom-role-contract.json", "3b4c6e3648356a0414de511108639a0ca79c04fb8b23465404c5de048b85250d"],
    ["custom-role-cases.json", "20f24a42f7a7f0364dbc8aea3f219a5b59fb9b5e18e8447c502c9986df81309a"],
  ]) {
    assert.equal(createHash("sha256").update(readFileSync(join("lib/contracts", file))).digest("hex"), want, file);
  }
});

test("the BFF decides every shared case as the Go API does", () => {
  assert.ok(cases.length >= 30);
  for (const c of cases) assert.equal(customRoleAllows(c.role, c.held, c.method, c.path), c.allowed, c.name);
});

test("a stored role that cannot be read allows nothing; only an absent one is none", () => {
  assert.equal(parseHeldRole(null), null);
  assert.equal(parseHeldRole(undefined), null);
  for (const bad of ["x", 1, {}, [], { base_role: "VIEWER", capabilities: ["findings.view"] }, { base_role: "VIEWER", capabilities: "all", retired: false }, { capabilities: ["findings.view"], retired: false }]) {
    assert.equal(customRoleAllows("VIEWER", parseHeldRole(bad), "GET", "/api/findings"), false, JSON.stringify(bad));
  }
  const good = parseHeldRole({ id: "r", name: "R", base_role: "VIEWER", capabilities: ["findings.view"], retired: false });
  assert.equal(customRoleAllows("VIEWER", good, "GET", "/api/findings"), true);
});

// What the pages already call each capability. A base role is offered one only if it has it, and none needs a paid plan.
const PAGE_CAPABILITY: Record<string, Capability> = {
  "findings.view": "viewFindings", "findings.assign": "manageExceptions", "controls.view": "viewControls", "checks.run": "runVerification",
  "scans.run": "triggerScan", "evidence.view": "viewEvidence", "reports.create": "runVerification", "remediation.view": "requestRemediation",
  "remediation.request": "requestRemediation", "remediation.approve": "approveRemediation", "exceptions.manage": "manageExceptions",
  "audit.view": "viewAuditTrail", "alerts.view": "viewControls", "alerts.manage": "manageAlertRoutes",
};
const sample = (path: string) => path.replace(/\/\*\*$/, "").replaceAll("*", "x");

test("no capability gives a base role anything it, or the plan, does not already have", () => {
  assert.deepEqual(Object.keys(PAGE_CAPABILITY).sort(), CUSTOM_ROLE_CAPABILITIES.map((c) => c.id).sort());
  for (const c of CUSTOM_ROLE_CAPABILITIES) {
    assert.ok(canUsePlan("free", PAGE_CAPABILITY[c.id]), c.id);
    assert.ok(canDo("ADMIN", PAGE_CAPABILITY[c.id]), c.id);
    const routes = contract.routes.filter((r) => r.any.includes(c.id));
    for (const role of c.base_roles) {
      assert.ok(role !== "ADMIN" && canDo(role as Role, PAGE_CAPABILITY[c.id]), `${role} ${c.id}`);
      for (const r of routes) {
        if (r.method !== "GET") assert.ok(roleMayCallApi(role, sample(r.path), r.method), `${role} ${r.method} ${r.path}`);
      }
      assert.ok(routes.some((r) => roleMayCallApi(role, sample(r.path), r.method)), `${role} gets nothing from ${c.id}`);
    }
  }
});

test("no administration route can be reached through a custom role", () => {
  const all: HeldRole = { base_role: "SECOPS", capabilities: CUSTOM_ROLE_CAPABILITIES.map((c) => c.id), retired: false };
  const paths = readdirSync("app/api", { recursive: true, encoding: "utf8" }).filter((f) => /(^|\/)route\.ts$/.test(f))
    .map((f) => "/api/" + f.replace(/\/?route\.ts$/, "").replace(/\[\[?\.\.\.[^/]+/g, "x").replace(/\[[^\]]+\]/g, "x"));
  assert.ok(paths.length > 100);
  for (const path of paths) {
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
      const required = apiRequiredRoles(path, method);
      if (Array.isArray(required) && required.length === 1) assert.equal(customRoleAllows("SECOPS", all, method, path), false, `${method} ${path}`);
    }
  }
});

test("the edge applies the role on the holder's next request, and refuses when it cannot be read", async () => {
  process.env.SENTINEL_JIT_SECRET ??= "x".repeat(48);
  process.env.SESSION_SECRET ??= "s".repeat(48);
  process.env.SENTINEL_API_URL = "http://go.test";
  process.env.IDENTITY_SOURCE = "postgres";
  process.env.INTERNAL_SERVICE_KEY = "k".repeat(32);
  const session = { email: "v@example.com", role: "VIEWER", tenantId: "t-a", iat: 1000 };
  const real = await import("./auth");
  mock.module("@/lib/auth", { namedExports: { ...real, verifySessionOutcome: async () => ({ session, reason: null }) } });
  let customRole: unknown = null;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ role: "VIEWER", status: "active", modules: ["Findings", "Assurance"], sessions_valid_after: 0, custom_role: customRole })) as typeof fetch;
  try {
    const { middleware } = await import("../middleware");
    const ask = async (path: string) => {
      const res = await middleware(new NextRequest(`http://localhost${path}`));
      return res.status === 200 ? "ok" : `${res.status} ${(await res.json()).error}`;
    };
    const held = (capabilities: unknown) => ({ id: "r", name: "R", base_role: "VIEWER", capabilities, retired: false });
    customRole = held(["findings.view"]);
    assert.equal(await ask("/api/findings"), "ok");
    assert.equal(await ask("/api/evidence"), "403 custom_role_refused");
    assert.equal(await ask("/api/notifications"), "403 custom_role_refused");
    assert.equal(await ask("/api/auth/account"), "ok");
    customRole = held(["evidence.view"]); // edited a moment later
    assert.equal(await ask("/api/evidence"), "ok");
    assert.equal(await ask("/api/findings"), "403 custom_role_refused");
    for (const broken of [{ ...held(["evidence.view"]), retired: true }, { ...held(["evidence.view"]), base_role: "SECOPS" }, held(null), "?"]) {
      customRole = broken;
      assert.equal(await ask("/api/evidence"), "403 custom_role_unavailable", JSON.stringify(broken));
    }
    customRole = null;
    assert.equal(await ask("/api/evidence"), "ok");
  } finally {
    globalThis.fetch = realFetch;
    mock.reset();
  }
});
