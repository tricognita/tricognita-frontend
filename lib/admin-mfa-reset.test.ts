import test from "node:test";
import assert from "node:assert/strict";
import { resetUserMfa, type MfaResetDeps, type ResetTarget } from "./admin-mfa-reset";
import { apiRequiredRoles, roleMayCallApi } from "./api-authz";
import { canDo } from "./rbac";
import type { Role } from "./auth";

const admin = { email: "admin@acme.test", role: "ADMIN", tenantId: "acme" };
const alice: ResetTarget = { id: "u1", email: "alice@acme.test", tenantId: "acme", mfaEnabled: true };

function deps(over: Partial<MfaResetDeps> & { target?: ResetTarget | null } = {}) {
  const calls = { disable: [] as Array<[string, string]>, audit: [] as string[] };
  const d: MfaResetDeps = {
    findById: async () => (over.target === undefined ? alice : over.target),
    disableMfa: async (t, actor) => { calls.disable.push([t.id, actor]); return true; },
    isUnavailable: (e) => e instanceof Error && e.name === "IdentityUnavailableError",
    audit: async (_s, type) => { calls.audit.push(type); return true; },
    ...over,
  };
  delete (d as { target?: unknown }).target;
  return { d, calls };
}
const body = { userId: "u1", confirm: "alice@acme.test" };

test("unauthenticated is 401 and nothing is read or changed", async () => {
  const { d, calls } = deps();
  const r = await resetUserMfa(null, body, d);
  assert.equal(r.status, 401);
  assert.equal(calls.disable.length, 0);
});

test("every non-ADMIN role is 403 and changes nothing", async () => {
  for (const role of ["SECOPS", "AUDITOR", "VIEWER", "CLIENT", "SOC_LEAD", "DEVSECOPS", "CLOUD_ENGINEER", "RED_TEAMER", "FINOPS_ANALYST", "DESIGNER", ""]) {
    const { d, calls } = deps();
    const r = await resetUserMfa({ ...admin, role }, body, d);
    assert.equal(r.status, 403, role);
    assert.equal(calls.disable.length, 0, role);
  }
});

test("edge + capability agree: only ADMIN", () => {
  assert.deepEqual(apiRequiredRoles("/api/auth/admin-reset-mfa", "POST"), ["ADMIN"]);
  for (const role of ["SECOPS", "AUDITOR", "VIEWER", "CLIENT", "SOC_LEAD", "DEVSECOPS", "CLOUD_ENGINEER", "RED_TEAMER", "FINOPS_ANALYST", "DESIGNER"]) {
    assert.equal(roleMayCallApi(role, "/api/auth/admin-reset-mfa", "POST"), false, role);
    assert.equal(canDo(role as Role, "resetUserMfa"), false, role);
  }
  assert.equal(roleMayCallApi("ADMIN", "/api/auth/admin-reset-mfa", "POST"), true);
  assert.equal(canDo("ADMIN", "resetUserMfa"), true);
});

test("tenant mismatch is 404 (existence not revealed); platform admin may cross tenants", async () => {
  const other: ResetTarget = { ...alice, tenantId: "globex" };
  const { d, calls } = deps({ target: other });
  assert.equal((await resetUserMfa(admin, body, d)).status, 404);
  assert.equal(calls.disable.length, 0);
  const plat = { ...admin, tenantId: "tricognita-global" };
  const ok = deps({ target: other });
  assert.equal((await resetUserMfa(plat, body, ok.d)).status, 200);
  assert.deepEqual(ok.calls.disable, [["u1", "admin@acme.test"]]);
});

test("unknown user is 404", async () => {
  const { d } = deps({ target: null });
  assert.equal((await resetUserMfa(admin, body, d)).status, 404);
});

test("self reset is refused even with a correct confirmation", async () => {
  const me: ResetTarget = { id: "me", email: "ADMIN@acme.test", tenantId: "acme", mfaEnabled: true };
  const { d, calls } = deps({ target: me });
  const r = await resetUserMfa(admin, { userId: "me", confirm: me.email }, d);
  assert.equal(r.status, 403);
  assert.equal(r.body.error, "self_reset_forbidden");
  assert.equal(calls.disable.length, 0);
});

test("confirmation must be the target email; missing/other text is 400", async () => {
  for (const confirm of [undefined, "", "yes", "bob@acme.test", 5]) {
    const { d, calls } = deps();
    const r = await resetUserMfa(admin, { userId: "u1", confirm }, d);
    assert.equal(r.status, 400, String(confirm));
    assert.equal(calls.disable.length, 0);
  }
  const ok = deps();
  assert.equal((await resetUserMfa(admin, { userId: "u1", confirm: "  ALICE@acme.test " }, ok.d)).status, 200);
});

test("malformed body is 400", async () => {
  const { d } = deps();
  for (const b of [null, "x", {}, { userId: 7 }]) assert.equal((await resetUserMfa(admin, b, d)).status, 400);
});

test("a user without MFA is 409", async () => {
  const { d, calls } = deps({ target: { ...alice, mfaEnabled: false } });
  assert.equal((await resetUserMfa(admin, body, d)).status, 409);
  assert.equal(calls.disable.length, 0);
});

test("success calls the store once with the admin as actor and mirrors the audit", async () => {
  const { d, calls } = deps();
  const r = await resetUserMfa(admin, body, d);
  assert.equal(r.status, 200);
  assert.deepEqual(calls.disable, [["u1", "admin@acme.test"]]);
  assert.deepEqual(calls.audit, ["user.mfa_reset"]);
  assert.equal(r.body.auditRecorded, true);
});

test("audit mirror failure is reported, not hidden, and does not undo the reset", async () => {
  const { d } = deps({ audit: async () => { throw new Error("go down"); } });
  const r = await resetUserMfa(admin, body, d);
  assert.equal(r.status, 200);
  assert.equal(r.body.auditRecorded, false);
});

test("identity store down fails closed with 503, on lookup and on write", async () => {
  const down = Object.assign(new Error("identity_unavailable: x"), { name: "IdentityUnavailableError" });
  const onFind = deps({ findById: async () => { throw down; } });
  assert.equal((await resetUserMfa(admin, body, onFind.d)).status, 503);
  const onWrite = deps({ disableMfa: async () => { throw down; } });
  const r = await resetUserMfa(admin, body, onWrite.d);
  assert.equal(r.status, 503);
  assert.equal(r.body.error, "identity_unavailable");
  assert.equal(onWrite.calls.audit.length, 0, "no audit entry for an action that did not happen");
});

test("other store errors are surfaced with their code, never swallowed", async () => {
  const { d } = deps({ disableMfa: async () => { throw new Error("mfa_unavailable"); } });
  const r = await resetUserMfa(admin, body, d);
  assert.equal(r.status, 503);
  assert.equal(r.body.error, "mfa_unavailable");
  const odd = deps({ disableMfa: async () => { throw new Error("SELECT secret FROM x: boom"); } });
  const r2 = await resetUserMfa(admin, body, odd.d);
  assert.equal(r2.status, 409);
  assert.equal(r2.body.error, "mfa_reset_failed", "raw error text is not echoed");
});
