import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

test("Account security screen wires Change Password and Self-Serve Deactivation with offboarding export guidance", () => {
  const src = read("app/dashboard/(product)/account/security/SecurityScreen.tsx");
  assert.match(src, /\/api\/auth\/password/);
  assert.match(src, /\/api\/auth\/account/);
  assert.match(src, /method:\s*"DELETE"/);
  assert.match(src, /\/login\?changed=1/);
  assert.match(src, /\/login\?deleted=1/);
  assert.match(src, /confirmPhrase="DEACTIVATE"/);
  assert.match(src, /support@tricognita\.com/);
});

test("Platform ops includes customer activation setup-link UI wired to POST /api/admin/platform/setup-link", () => {
  const src = read("app/dashboard/(legacy)/admin/platform/page.tsx");
  assert.match(src, /\/api\/admin\/platform\/setup-link/);
  assert.match(src, /Customer activation & setup link/);
});

test("UsersScreen exposes customer roles cleanly and clarifies user deactivation vs irreversible erasure", () => {
  const src = read("app/dashboard/(product)/admin/users/UsersScreen.tsx");
  for (const role of ["ADMIN", "SECOPS", "SOC_LEAD", "DEVSECOPS", "CLOUD_ENGINEER", "AUDITOR", "VIEWER"]) {
    assert.ok(src.includes(`"${role}"`), `missing role ${role}`);
  }
  assert.match(src, /Deactivate \$\{user\.name\}/);
  assert.match(src, /Audit history is preserved/);
  assert.match(src, /\/setup-password/);
});

test("Registration page renders invite-only onboarding by default and login supports Forgot guidance", () => {
  const regPage = read("app/register/page.tsx");
  const regClient = read("app/register/ClientPage.tsx");
  const loginClient = read("app/login/ClientPage.tsx");
  assert.match(regPage, /ENABLE_OPEN_REGISTRATION === "true"/);
  assert.match(regClient, /Invite-only workspace access/);
  assert.match(regClient, /support@tricognita\.com/);
  assert.match(loginClient, /Password reset guidance/);
  assert.match(loginClient, /support@tricognita\.com/);
  assert.match(loginClient, /params\.get\("changed"\) === "1"/);
});

test("Dashboard verification surfaces do not make false scheduled re-check claims", () => {
  const files = [
    "app/dashboard/(product)/overview/OverviewScreen.tsx",
    "app/dashboard/(product)/assurance/verification/VerificationScreen.tsx",
    "lib/product/VerificationSummary.tsx",
    "app/dashboard/(product)/assurance/AssuranceScreen.tsx",
    "app/dashboard/(product)/controls/[controlId]/ControlDetailScreen.tsx",
  ];
  for (const f of files) {
    const src = read(f);
    assert.doesNotMatch(src, /Controls are re-checked on schedule/);
    assert.doesNotMatch(src, /re-checked on schedule/);
    assert.doesNotMatch(src, /Next verification/);
  }
});

test("FindingDetailScreen links customer-applied remediation guidance to Verify now", () => {
  const src = read("app/dashboard/(product)/findings/[findingId]/FindingDetailScreen.tsx");
  assert.match(src, /Open control &amp; Verify now/);
  assert.match(src, /f\.remediationUrl/);
});
