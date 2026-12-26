// Route-handler tests for PUT /api/auth/users/[id], focused on the RC-3 modules update and its guards. The real handler
// runs; cookies, session, user store and audit are replaced. Synthetic data only.
import { test, mock } from "node:test";
import assert from "node:assert/strict";

type Sess = { email: string; role: string; tenantId: string } | null;
const st = {
  session: null as Sess,
  target: { id: "u2", email: "t@a.test", role: "VIEWER", tenantId: "t-a", modules: ["Findings"] } as Record<string, unknown> | null,
  updated: [] as Array<[string, string[]]>,
  order: [] as string[], auditRefuses: false, statusError: null as string | null, findError: null as string | null,
  deleteResult: true as boolean, deleteError: null as string | null, deleted: [] as string[],
};
mock.module("next/headers", { namedExports: { cookies: async () => ({ get: () => ({ value: "sess" }) }) } });
mock.module("@/lib/auth", { namedExports: { verifySession: async () => st.session, sessionCookieName: () => "session", ROLES: ["ADMIN", "SECOPS", "VIEWER"] } });
mock.module("@/lib/server-audit", { namedExports: {
  recordServerAuditEvent: async () => {},
  auditUserChange: async (_s: unknown, audits: Array<{ type: string; privileged: boolean }>) => {
    st.order.push(...audits.map((a) => `audit:${a.type}`));
    return st.auditRefuses && audits.some((a) => a.privileged) ? Response.json({ error: "audit_unavailable" }, { status: 503 }) : null;
  },
} });
mock.module("@/lib/users", { namedExports: {
  updateRole: async () => { st.order.push("role"); return st.target; }, setStatus: async () => { if (st.statusError) throw new Error(st.statusError); st.order.push("status"); return st.target; }, updatePlan: async () => null, deleteUser: async (id: string) => { if (st.deleteError) throw new Error(st.deleteError); st.deleted.push(id); return st.deleteResult; },
  sanitize: (u: Record<string, unknown>) => ({ id: u.id, modules: u.modules }),
  findByEmail: async () => ({ id: "u-admin", email: "admin@a.test", role: "ADMIN", tenantId: "t-a" }),
  findById: async () => { if (st.findError) throw new Error(st.findError); return st.target; },
  updateModules: async (id: string, m: string[]) => { st.updated.push([id, m]); st.order.push("modules"); return { ...st.target, modules: m }; },
} });

const put = async (body: unknown, id = "u2") => (await import("../app/api/auth/users/[id]/route")).PUT(
  new Request(`http://localhost/api/auth/users/${id}`, { method: "PUT", body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
const reset = () => { st.session = { email: "admin@a.test", role: "ADMIN", tenantId: "t-a" }; st.target = { id: "u2", email: "t@a.test", role: "VIEWER", tenantId: "t-a", modules: ["Findings"] }; st.updated = []; st.order = []; st.auditRefuses = false; st.statusError = null; st.findError = null; st.deleteResult = true; st.deleteError = null; st.deleted = []; };

test("no session 401; non-admin 403; nothing changes", async () => {
  reset(); st.session = null;
  assert.equal((await put({ modules: ["Findings"] })).status, 401);
  st.session = { email: "s@a.test", role: "SECOPS", tenantId: "t-a" };
  assert.equal((await put({ modules: ["Findings"] })).status, 403);
  assert.equal(st.updated.length, 0);
});

test("a user in another tenant is reported as not_found (existence not revealed) and is not changed", async () => {
  reset(); st.target = { ...st.target!, tenantId: "t-b" };
  const r = await put({ modules: ["Findings"] });
  assert.equal(r.status, 404); assert.equal((await r.json()).error, "not_found");
  assert.equal(st.updated.length, 0);
});

test("a valid module list is stored as sent; an empty list is allowed (grants nothing)", async () => {
  reset();
  const a = await put({ modules: ["Findings", "Audit Trail"] });
  assert.equal(a.status, 200); assert.deepEqual((await a.json()).user.modules, ["Findings", "Audit Trail"]);
  const b = await put({ modules: [] });
  assert.equal(b.status, 200);
  assert.deepEqual(st.updated.map((u) => u[1]), [["Findings", "Audit Trail"], []]);
});

test("unknown, duplicate or non-array modules are 400 invalid_modules and store nothing", async () => {
  reset();
  for (const modules of [["Findings", "Nope"], ["Findings", "Findings"], "Findings", [1]]) {
    const r = await put({ modules });
    assert.equal(r.status, 400, JSON.stringify(modules)); assert.equal((await r.json()).error, "invalid_modules");
  }
  assert.equal(st.updated.length, 0);
});

test("an unsupported field (looks like a suspension but is not) is refused, not silently ignored", async () => {
  reset();
  const r = await put({ active: false });
  assert.equal(r.status, 400);
  const j = await r.json();
  assert.equal(j.error, "unsupported_field"); assert.deepEqual(j.fields, ["active"]);
  assert.equal((await put({})).status, 400);
  assert.equal((await put([1])).status, 400);
});

// RG-D1: revoking a pending invite goes through DELETE; the identity service answers 200 once it allows it, and a
// remaining refusal reaches the admin as a clear 4xx, never a 500.
const del = async (id = "u2") => (await import("../app/api/auth/users/[id]/route")).DELETE(
  new Request(`http://localhost/api/auth/users/${id}`, { method: "DELETE" }), { params: Promise.resolve({ id }) });

test("DELETE of a pending invite is 200 for an admin of the same tenant", async () => {
  reset(); st.target = { ...st.target!, status: "invite" };
  const r = await del();
  assert.equal(r.status, 200); assert.equal((await r.json()).deleted, true);
  assert.deepEqual(st.deleted, ["u2"]);
});

test("DELETE: non-admin 403, other tenant 404, self 400; nothing is deleted", async () => {
  reset(); st.session = { email: "s@a.test", role: "SECOPS", tenantId: "t-a" };
  assert.equal((await del()).status, 403);
  reset(); st.target = { ...st.target!, tenantId: "t-b" };
  assert.equal((await del()).status, 404);
  reset(); assert.equal((await del("u-admin")).status, 400);
  assert.equal(st.deleted.length, 0);
});

test("DELETE: a 409 from the identity service becomes a 409 with its code, an admin refusal 403, last_admin unchanged", async () => {
  reset(); st.deleteError = "invite_must_set_password";
  const a = await del();
  assert.equal(a.status, 409); assert.equal((await a.json()).error, "invite_must_set_password");
  st.deleteError = "plan_managed_by_contract";
  assert.equal((await del()).status, 409);
  st.deleteError = "admin_required";
  assert.equal((await del()).status, 403);
  st.deleteError = "last_admin";
  const l = await del();
  assert.equal(l.status, 403); assert.equal((await l.json()).error, "last_admin");
});

test("DELETE of a user the service does not know is 404", async () => {
  reset(); st.deleteResult = false;
  assert.equal((await del()).status, 404);
});

const patch = async (body: unknown, id = "u2") => (await import("../app/api/auth/users/[id]/route")).PATCH(
  new Request(`http://localhost/api/auth/users/${id}`, { method: "PATCH", body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });

test("PATCH records every change before it makes the first one", async () => {
  reset();
  assert.equal((await patch({ role: "SECOPS", modules: ["Findings"] })).status, 200);
  assert.deepEqual(st.order, ["audit:role.changed", "audit:user.modules_changed", "role", "modules"]);
});

test("PATCH: a refused record is 503 and nothing changes; one bad field means nothing is recorded or changed", async () => {
  reset(); st.auditRefuses = true;
  assert.equal((await patch({ role: "ADMIN", modules: ["Findings"] })).status, 503);
  assert.ok(!st.order.includes("role") && !st.order.includes("modules"), st.order.join());
  reset();
  assert.equal((await patch({ role: "SECOPS", modules: ["No such module"] })).status, 400);
  assert.deepEqual(st.order, []);
});

test("PATCH: a refusal from the identity service stays a clear 409", async () => {
  reset(); st.statusError = "invite_must_set_password";
  const r = await patch({ status: "active" });
  assert.equal(r.status, 409);
  assert.equal((await r.json()).error, "invite_must_set_password");
});

test("reactivating over the seat limit, and any change in a suspended organisation, are a clear 403", async () => {
  reset(); st.statusError = "plan_limit_reached";
  const full = await put({ status: "active" });
  assert.equal(full.status, 403);
  const j = await full.json();
  assert.equal(j.error, "plan_limit_reached"); assert.match(j.message, /user limit is reached/);
  reset(); st.findError = "tenant_suspended";
  const { PATCH, DELETE } = await import("../app/api/auth/users/[id]/route");
  const ctx = { params: Promise.resolve({ id: "u2" }) };
  const patch = new Request("http://localhost/api/auth/users/u2", { method: "PATCH", body: JSON.stringify({ role: "VIEWER" }) });
  for (const r of [await put({ role: "VIEWER" }), await PATCH(patch, ctx), await DELETE(new Request("http://localhost/x"), ctx)]) {
    assert.equal(r.status, 403); assert.equal((await r.json()).error, "tenant_suspended");
  }
});
