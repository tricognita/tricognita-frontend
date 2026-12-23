import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { apiRequiredRoles, AUDIT_EVENTS_ROLES, roleMayCallApi } from "../api-authz";
import { canDo, type Capability } from "../rbac";
import { ROLES_BY_CAPABILITY } from "../rbac-roster";
import type { Role } from "../auth";
import { planRemediationEvidence, shapeRemediationEvidence, validateRemediationEvidence } from "./remediation-evidence";

const ROLES = ["ADMIN", "SECOPS", "AUDITOR", "VIEWER", "CLIENT", "SOC_LEAD", "DEVSECOPS", "CLOUD_ENGINEER", "RED_TEAMER",
  "FINOPS_ANALYST", "DESIGNER"] as Role[];
const READERS = ["ADMIN", "SECOPS", "SOC_LEAD", "DEVSECOPS", "RED_TEAMER", "FINOPS_ANALYST", "CLOUD_ENGINEER"];
// The Go API is a separate repository. Checked out next to this one as ../api, these tests hold both to one list.
const repo = path.resolve(process.cwd(), "..");
const noGo = !existsSync(path.join(repo, "api/remediation_governance_api.go")) && "Go API source is not in this repository";
const go = (file: string) => readFileSync(path.join(repo, file), "utf8");
const allowed = (p: string, method: string) => ROLES.filter((r) => roleMayCallApi(r, p, method)).sort();

test("all 11 roles: policies are written by ADMIN, the kill switch by ADMIN and SECOPS, reads are unchanged", () => {
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    assert.deepEqual(allowed("/api/remediation/policies", method), ["ADMIN"], method);
    assert.deepEqual(allowed("/api/remediation/kill-switch", method), ["ADMIN", "SECOPS"], method);
  }
  for (const p of ["/api/remediation", "/api/remediation/policies", "/api/remediation/kill-switch"]) {
    assert.deepEqual(allowed(p, "GET"), [...READERS].sort(), p);
  }
});

test("D-11: AUDITOR reads remediation evidence and nothing else on that surface", { skip: noGo }, () => {
  const readers = ["ADMIN", "AUDITOR", "SECOPS", "SOC_LEAD"]; // DEVSECOPS and CLOUD_ENGINEER: not approved
  for (const p of ["/api/remediation/some-id/evidence", "/api/remediation/some-id/evidence?x=1"]) assert.deepEqual(allowed(p, "GET"), readers, p);
  assert.deepEqual(ROLES.filter((r) => canDo(r, "viewRemediationEvidence")).sort(), readers);
  assert.deepEqual([...ROLES_BY_CAPABILITY.viewRemediationEvidence].sort(), readers);
  for (const p of ["/api/remediation/some-id/evidence/x", "/api/remediation/some-id/evidencex", "/api/remediation/a/b/evidence", "/api/remediation/evidence", "/api/remediation"]) {
    assert.equal(roleMayCallApi("AUDITOR", p, "GET"), false, p);
  }
  for (const verb of ["evidence", "approve", "reject", "execute", "rollback"]) {
    assert.equal(roleMayCallApi("AUDITOR", `/api/remediation/some-id/${verb}`, "POST"), false, verb);
  }
  const m = go("api/remediation_governance_api.go").match(/remediationEvidenceRoles = map\[string\]bool\{([^}]*)\}/);
  assert.ok(m);
  assert.deepEqual([...m[1].matchAll(/"([A-Z_]+)"/g)].map((x) => x[1]).sort(), readers);
});

test("nothing else moved: requests, decisions, rollback and manual fixes keep the remediation policy", () => {
  for (const p of ["/api/remediation", "/api/remediation/some-id/approve", "/api/remediation/some-id/rollback", "/api/remediation/manual"]) {
    assert.deepEqual(apiRequiredRoles(p, "POST"), apiRequiredRoles("/api/remediation"), p);
  }
  assert.deepEqual(allowed("/api/remediation/actions/x", "POST"), ["ADMIN"]);
});

test("edge, capability matrix, roster and the Go handlers name the same roles", { skip: noGo }, () => {
  const src = go("api/remediation_governance_api.go");
  for (const [handler, route, capability] of [
    ["handleRemediationPolicies", "/api/remediation/policies", "manageRemediationPolicy"],
    ["handleRemediationKillSwitch", "/api/remediation/kill-switch", "operateKillSwitch"],
  ] as Array<[string, string, Capability]>) {
    const body = src.slice(src.indexOf(`func ${handler}(`));
    const m = body.match(/governanceActor\(w, r, true, ([^)]*)\)/);
    assert.ok(m, `${handler} no longer names its writer roles`);
    const roles = [...m[1].matchAll(/"([A-Z_]+)"/g)].map((x) => x[1]).sort();
    assert.ok(roles.length > 0, handler);
    assert.deepEqual(allowed(route, "POST"), roles, `edge: ${route}`);
    assert.deepEqual(ROLES.filter((r) => canDo(r, capability)).sort(), roles, `rbac: ${capability}`);
    assert.deepEqual([...ROLES_BY_CAPABILITY[capability]].sort(), roles, `roster: ${capability}`);
  }
});

test("the DTOs carry exactly the fields the Go structs send", { skip: noGo }, () => {
  const store = go("api/remediation/governance_store.go");
  const dto = readFileSync("lib/api/dto/remediation-governance.ts", "utf8");
  for (const [struct, iface] of [["WindowSpec", "MaintenanceWindowDTO"], ["PolicyRecord", "RemediationPolicyDTO"],
    ["KillSwitch", "KillSwitchDTO"], ["EvidenceEvent", "RemediationEvidenceEventDTO"]]) {
    const g = store.match(new RegExp(`type ${struct} struct \\{\\n([\\s\\S]*?)\\n\\}`));
    const t = dto.match(new RegExp(`interface ${iface} \\{\\n([\\s\\S]*?)\\n\\}`));
    assert.ok(g && t, `${struct} / ${iface} not found`);
    const sent = [...g[1].matchAll(/json:"([A-Za-z]+)/g)].map((x) => x[1]).sort();
    const typed = [...t[1].matchAll(/^ {2}([A-Za-z]+)\??:/gm)].map((x) => x[1]).sort();
    assert.deepEqual(typed, sent, iface);
  }
});

test("BFF evidence plan: every role, and an id that is not a UUID never reaches the API", () => {
  const id = "00000000-0000-0000-0000-000000000001";
  for (const role of [...ROLES, null, undefined, "NOBODY"]) {
    const p = planRemediationEvidence(role, id);
    const may = ["ADMIN", "SECOPS", "SOC_LEAD", "AUDITOR"].includes(role ?? "");
    assert.equal(p.ok, may, String(role));
    if (!p.ok) assert.equal(p.status, 403, String(role));
  }
  for (const bad of ["", "actions", "../policies", `${id}/approve`, `${id}?x=1`]) {
    const p = planRemediationEvidence("AUDITOR", bad);
    assert.equal(p.ok, false, bad);
    if (!p.ok) assert.equal(p.status, 404, bad);
  }
});

test("BFF evidence response: only listed fields pass; a body without events is not a success", () => {
  const e = { auditId: 1, seq: 2, action: "remediation_approved", actor: "a@client.example.test", at: "t", hash: "h" };
  const out = shapeRemediationEvidence({ events: [{ ...e, metadata: { token: "SECRET" }, reason: "SECRET" }], extra: "SECRET" }, "id");
  assert.deepEqual(out, { requestId: "id", events: [e] });
  assert.equal(validateRemediationEvidence({ events: [] }), null);
  for (const b of [null, {}, { events: "x" }]) assert.notEqual(validateRemediationEvidence(b), null);
});

test("the evidence route binds the plan and serves no other verb on GET; the audit log roles equal the Go list", { skip: noGo }, () => {
  const src = readFileSync(path.join(process.cwd(), "app/api/remediation/[id]/[verb]/route.ts"), "utf8");
  const get = src.slice(src.indexOf("export async function GET("));
  assert.match(get, /verb !== "evidence"/);
  assert.match(get, /planRemediationEvidence\(session\.role, id\)/);
  const m = go("api/audit_events_api.go").match(/auditTrailRoles = map\[string\]bool\{([^}]*)\}/);
  assert.ok(m);
  assert.deepEqual([...m[1].matchAll(/"([A-Z_]+)"/g)].map((x) => x[1]).sort(), [...AUDIT_EVENTS_ROLES].sort());
});
