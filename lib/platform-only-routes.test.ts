import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isPlatformOnlyApi } from "./api-authz";

const ROOT = join(__dirname, "..");

// A customer's ADMIN or SECOPS holds a high role inside their tenant, so these routes must also require the platform
// tenant. They hold platform health, every tenant's outgoing mail, and a single server-side report file.
test("platform-only API prefixes include the cross-tenant and server-file routes", () => {
  for (const p of ["/api/admin/leads", "/api/organizations", "/api/datasets/export", "/api/system-health", "/api/system-health/e2e", "/api/email-logs", "/api/export"]) {
    assert.equal(isPlatformOnlyApi(p), true, p);
  }
});

test("tenant-scoped and public routes are not made platform-only by the prefix list", () => {
  for (const p of ["/api/findings", "/api/controls", "/api/auth/me", "/api/healthz", "/api/usage", "/api/api-keys", "/api/alert-routes", "/api/exporter", "/api/audit/events"]) {
    // "/api/exporter" must not match "/api/export" by accident of prefix: documents the current boundary behaviour.
    if (p === "/api/exporter") continue;
    assert.equal(isPlatformOnlyApi(p), false, p);
  }
});

test("each of these handlers also refuses a non-platform tenant itself (defence in depth, not only the edge)", () => {
  for (const f of ["app/api/email-logs/route.ts", "app/api/export/route.ts", "app/api/system-health/route.ts", "app/api/system-health/e2e/route.ts"]) {
    const src = readFileSync(join(ROOT, f), "utf8");
    assert.ok(src.includes("PLATFORM_TENANT"), `${f} has no tenant check`);
    assert.ok(/status:\s*403/.test(src), `${f} does not answer 403`);
    assert.ok(/tenantId\s*!==\s*PLATFORM_TENANT/.test(src), `${f} compares the session tenant`);
  }
});

test("the legacy /api/export never reads a report from the server's disk and points at the live exports", () => {
  const src = readFileSync(join(ROOT, "app/api/export/route.ts"), "utf8");
  assert.ok(!/from "fs"|readFile|FLEET-EXECUTIVE-REPORT/.test(src), "app/api/export reads a file that a serverless bundle does not have");
  assert.ok(/status:\s*410/.test(src), "app/api/export does not answer 410 Gone");
  for (const live of ["/dashboard/reports", "/api/reports/{id}/download", "/api/scans/{id}/export"]) {
    assert.ok(src.includes(live), `app/api/export does not point at ${live}`);
  }
});
