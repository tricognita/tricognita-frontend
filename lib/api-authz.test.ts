import test from "node:test";
import assert from "node:assert/strict";

import { apiRequiredRoles, requiresFreshLiveness, roleMayCallApi } from "./api-authz";

// The UI uses roleMayCallApi to avoid issuing requests the edge would refuse
// (an AUDITOR's remediation reads were a 403 on every page). It must agree with
// apiRequiredRoles exactly — it is a mirror of the edge rule, never a looser one.

test("AUDITOR may not read remediation; operational roles may", () => {
  assert.equal(roleMayCallApi("AUDITOR", "/api/remediation"), false);
  assert.equal(roleMayCallApi("AUDITOR", "/api/remediation/actions"), false);
  for (const role of ["ADMIN", "SECOPS", "SOC_LEAD", "DEVSECOPS", "CLOUD_ENGINEER"]) {
    assert.equal(roleMayCallApi(role, "/api/remediation"), true, role);
  }
});

test("it agrees with apiRequiredRoles for every role on the remediation paths", () => {
  const roles = ["ADMIN", "SECOPS", "AUDITOR", "VIEWER", "CLIENT", "SOC_LEAD", "DEVSECOPS",
    "CLOUD_ENGINEER", "RED_TEAMER", "FINOPS_ANALYST"];
  for (const path of ["/api/remediation", "/api/remediation/actions"]) {
    const required = apiRequiredRoles(path);
    assert.ok(Array.isArray(required), `${path} is role-gated`);
    for (const role of roles) {
      assert.equal(roleMayCallApi(role, path), (required as string[]).includes(role), `${role} ${path}`);
    }
  }
});

test("no role and unclassified paths fail closed", () => {
  assert.equal(roleMayCallApi(null, "/api/remediation"), false);
  assert.equal(roleMayCallApi(undefined, "/api/controls"), false);
  assert.equal(roleMayCallApi("ADMIN", "/api/definitely-not-a-classified-route"), false);
});

test("alert delivery status is readable by any signed-in tenant role; redrive is ADMIN only", () => {
  const roles = ["ADMIN", "SECOPS", "AUDITOR", "VIEWER", "CLIENT", "SOC_LEAD", "DEVSECOPS",
    "CLOUD_ENGINEER", "RED_TEAMER", "FINOPS_ANALYST"];
  assert.equal(apiRequiredRoles("/api/alert-deliveries"), "any");
  assert.equal(apiRequiredRoles("/api/alert-deliveries", "GET"), "any");
  const redrive = "/api/alert-deliveries/6f1e7c3a-0b6d-4c1f-9d55-1a2b3c4d5e6f/redrive";
  assert.deepEqual(apiRequiredRoles(redrive, "POST"), ["ADMIN"]);
  for (const role of roles) {
    assert.equal(roleMayCallApi(role, "/api/alert-deliveries"), true, `read ${role}`);
    assert.equal(roleMayCallApi(role, redrive, "POST"), role === "ADMIN", `redrive ${role}`);
  }
  // A designer account has no allow-list entry for either; nobody unauthenticated gets in.
  assert.equal(roleMayCallApi("DESIGNER", "/api/alert-deliveries"), false);
  assert.equal(roleMayCallApi("DESIGNER", redrive, "POST"), false);
  assert.equal(roleMayCallApi(null, "/api/alert-deliveries"), false);
});

// Regression (staging acceptance 2026-11-15): SECOPS could POST /api/credentials past the edge.
test("connecting, editing or disconnecting a cloud account is ADMIN only; reading and testing are not widened or narrowed", () => {
  const operators = ["ADMIN", "SECOPS", "SOC_LEAD", "DEVSECOPS", "RED_TEAMER", "FINOPS_ANALYST", "CLOUD_ENGINEER"];
  const others = ["AUDITOR", "VIEWER", "CLIENT"];
  const id = "6f1e7c3a-0b6d-4c1f-9d55-1a2b3c4d5e6f";
  for (const role of [...operators, ...others]) {
    const admin = role === "ADMIN";
    assert.equal(roleMayCallApi(role, "/api/credentials", "POST"), admin, `connect ${role}`);
    assert.equal(roleMayCallApi(role, "/api/credentials", "DELETE"), admin, `disconnect ${role}`);
    assert.equal(roleMayCallApi(role, `/api/credentials/${id}`, "DELETE"), admin, `disconnect by id ${role}`);
    assert.equal(roleMayCallApi(role, `/api/credentials/${id}`, "PATCH"), admin, `edit ${role}`);
    // Unchanged: the read and the connection test keep the operator read policy.
    assert.equal(roleMayCallApi(role, "/api/credentials"), operators.includes(role), `read ${role}`);
    assert.equal(roleMayCallApi(role, `/api/credentials/test/${id}`, "POST"), operators.includes(role), `test ${role}`);
  }
  assert.equal(requiresFreshLiveness("/api/credentials", "POST"), true);
});

test("every alert-delivery mutation forces a fresh liveness lookup; the read keeps the cache", () => {
  const redrive = "/api/alert-deliveries/6f1e7c3a-0b6d-4c1f-9d55-1a2b3c4d5e6f/redrive";
  assert.equal(requiresFreshLiveness(redrive, "POST"), true);
  assert.equal(requiresFreshLiveness("/api/alert-deliveries", "GET"), false);
});

// B: /api/scan is platform-operator only (Go requires CISO, which the BFF never mints).
test("/api/scan: only ADMIN may call it, and only from the platform tenant; customer roles never", async () => {
  const { isPlatformOnlyApi } = await import("./api-authz");
  const roles = ["ADMIN", "SECOPS", "AUDITOR", "VIEWER", "CLIENT", "SOC_LEAD", "DEVSECOPS",
    "CLOUD_ENGINEER", "RED_TEAMER", "FINOPS_ANALYST", "DESIGNER", "NOPE"];
  for (const path of ["/api/scan", "/api/scan/status"]) {
    assert.equal(isPlatformOnlyApi(path), true, `${path} platform-only`);
    for (const role of roles) assert.equal(roleMayCallApi(role, path), role === "ADMIN", `${role} ${path}`);
  }
  // tenant-scoped scanning is unaffected
  assert.equal(isPlatformOnlyApi("/api/cloud/scan"), false);
  assert.equal(roleMayCallApi("SECOPS", "/api/cloud/scan"), apiRequiredRoles("/api/cloud/scan") === null || (apiRequiredRoles("/api/cloud/scan") as string[]).includes("SECOPS"));
});

test("W2: scan history is read like findings; only ADMIN and SECOPS may start a scan", () => {
  assert.equal(roleMayCallApi("VIEWER", "/api/scans", "GET"), true);
  assert.equal(roleMayCallApi("AUDITOR", "/api/scans/abc", "GET"), true);
  assert.equal(roleMayCallApi("ADMIN", "/api/scans", "POST"), true);
  assert.equal(roleMayCallApi("SECOPS", "/api/scans", "POST"), true);
  for (const r of ["VIEWER", "AUDITOR", "SOC_LEAD", "DEVSECOPS", "CLOUD_ENGINEER", "CLIENT"]) {
    assert.equal(roleMayCallApi(r, "/api/scans", "POST"), false, `${r} must not start a scan`);
  }
});

test("API key policy is ADMIN-only on GET and PUT, rotate is ADMIN-only on POST, and all force fresh liveness", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  for (const role of ["ADMIN", "SECOPS", "AUDITOR", "VIEWER", "CLIENT", "SOC_LEAD", "DEVSECOPS", "CLOUD_ENGINEER", "DESIGNER"]) {
    assert.equal(roleMayCallApi(role, "/api/api-keys/policy", "GET"), role === "ADMIN", `GET policy ${role}`);
    assert.equal(roleMayCallApi(role, "/api/api-keys/policy", "PUT"), role === "ADMIN", `PUT policy ${role}`);
    assert.equal(roleMayCallApi(role, `/api/api-keys/${id}/rotate`, "POST"), role === "ADMIN", `POST rotate ${role}`);
  }
  assert.equal(requiresFreshLiveness("/api/api-keys/policy", "GET"), true);
  assert.equal(requiresFreshLiveness("/api/api-keys/policy", "PUT"), true);
  assert.equal(requiresFreshLiveness(`/api/api-keys/${id}/rotate`, "POST"), true);
});
test("custom frameworks are changed by administrators only; the auditor package follows the evidence right", () => {
  for (const role of ["SECOPS", "AUDITOR", "VIEWER"]) {
    assert.equal(roleMayCallApi(role, "/api/compliance/custom-frameworks", "GET"), true, role);
    assert.equal(roleMayCallApi(role, "/api/compliance/custom-frameworks/x", "PUT"), false, role);
  }
  assert.equal(roleMayCallApi("ADMIN", "/api/compliance/custom-frameworks/x", "DELETE"), true);
  for (const p of ["/api/compliance/custom-frameworks", "/api/compliance/evidence-package"]) assert.equal(roleMayCallApi("DESIGNER", p, "GET"), false, p);
  assert.equal(roleMayCallApi("AUDITOR", "/api/compliance/evidence-package", "GET"), true);
});

test("threat detections are read with findings; status changes use assigner roles; retention is ADMIN only", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  assert.equal(roleMayCallApi("VIEWER", "/api/threats/detections", "GET"), true);
  assert.equal(roleMayCallApi("VIEWER", "/api/threats/settings", "GET"), true);
  for (const role of ["ADMIN", "SECOPS", "SOC_LEAD"]) assert.equal(roleMayCallApi(role, `/api/threats/detections/${id}`, "PATCH"), true, role);
  for (const role of ["VIEWER", "AUDITOR", "DEVSECOPS", "CLOUD_ENGINEER", "CLIENT", "DESIGNER"]) {
    assert.equal(roleMayCallApi(role, `/api/threats/detections/${id}`, "PATCH"), false, role);
  }
  assert.equal(roleMayCallApi("ADMIN", "/api/threats/settings", "PUT"), true);
  for (const role of ["SECOPS", "SOC_LEAD", "VIEWER", "AUDITOR", "DEVSECOPS", "CLOUD_ENGINEER", "CLIENT", "DESIGNER"]) {
    assert.equal(roleMayCallApi(role, "/api/threats/settings", "PUT"), false, role);
  }
  assert.equal(roleMayCallApi("DESIGNER", "/api/threats/detections", "GET"), false);
  assert.equal(requiresFreshLiveness(`/api/threats/detections/${id}`, "PATCH"), true);
  assert.equal(requiresFreshLiveness("/api/threats/settings", "PUT"), true);
});

test("finding AI settings are read with findings and changed by ADMIN; explain requires viewFindings roles", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  assert.equal(roleMayCallApi("VIEWER", "/api/findings/ai-settings", "GET"), true);
  assert.equal(roleMayCallApi("VIEWER", `/api/findings/${id}/explain`, "POST"), true);
  assert.equal(roleMayCallApi("ADMIN", "/api/findings/ai-settings", "PUT"), true);
  for (const role of ["SECOPS", "SOC_LEAD", "VIEWER", "AUDITOR", "DEVSECOPS", "CLOUD_ENGINEER", "CLIENT", "DESIGNER"]) {
    assert.equal(roleMayCallApi(role, "/api/findings/ai-settings", "PUT"), false, role);
  }
  assert.equal(roleMayCallApi("DESIGNER", "/api/findings/ai-settings", "GET"), false);
  assert.equal(roleMayCallApi("DESIGNER", `/api/findings/${id}/explain`, "POST"), false);
  assert.equal(requiresFreshLiveness("/api/findings/ai-settings", "PUT"), true);
  assert.equal(requiresFreshLiveness(`/api/findings/${id}/explain`, "POST"), true);
});

test("finding tickets inherit finding read permissions", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  assert.deepEqual(apiRequiredRoles(`/api/findings/${id}/ticket`, "GET"), apiRequiredRoles(`/api/findings/${id}`, "GET"));
  assert.equal(roleMayCallApi("VIEWER", `/api/findings/${id}/ticket`, "GET"), true);
  assert.equal(roleMayCallApi("DESIGNER", `/api/findings/${id}/ticket`, "GET"), true);
  assert.equal(roleMayCallApi(null, `/api/findings/${id}/ticket`, "GET"), false);
});

test("Kubernetes benchmark coverage admits the same roles as /api/cloud/kspm and denies DESIGNER", () => {
  assert.deepEqual(apiRequiredRoles("/api/k8s/coverage", "GET"), apiRequiredRoles("/api/cloud/kspm", "GET"));
  for (const role of ["ADMIN", "SECOPS", "AUDITOR", "VIEWER"]) {
    assert.equal(roleMayCallApi(role, "/api/k8s/coverage", "GET"), true, role);
  }
  assert.equal(roleMayCallApi("DESIGNER", "/api/k8s/coverage", "GET"), false);
  assert.equal(roleMayCallApi(null, "/api/k8s/coverage", "GET"), false);
  assert.equal(requiresFreshLiveness("/api/k8s/coverage", "GET"), false);
});

test("Kubernetes running clusters and code rule parity admit read roles and deny DESIGNER", () => {
  assert.deepEqual(apiRequiredRoles("/api/k8s/clusters", "GET"), apiRequiredRoles("/api/cloud/kspm", "GET"));
  assert.deepEqual(apiRequiredRoles("/api/code/rule-parity", "GET"), apiRequiredRoles("/api/code/scans", "GET"));
  for (const p of ["/api/k8s/clusters", "/api/code/rule-parity", "/api/cloud/problems"]) {
    for (const role of ["ADMIN", "SECOPS", "AUDITOR", "VIEWER"]) {
      assert.equal(roleMayCallApi(role, p, "GET"), true, `${role} ${p}`);
    }
    assert.equal(roleMayCallApi("DESIGNER", p, "GET"), false, p);
    assert.equal(roleMayCallApi(null, p, "GET"), false, p);
    assert.equal(requiresFreshLiveness(p, "GET"), false, p);
  }
});
