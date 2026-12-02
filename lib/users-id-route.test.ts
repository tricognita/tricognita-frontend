// Route-handler tests for PUT /api/auth/users/[id], focused on the RC-3 modules update and its guards. The real handler
// runs; cookies, session, user store and audit are replaced. Synthetic data only.
import { test, mock } from "node:test";
import assert from "node:assert/strict";

type Sess = { email: string; role: string; tenantId: string } | null;
const st = {
  session: null as Sess,
  target: { id: "u2", email: "t@a.test", role: "VIEWER", tenantId: "t-a", modules: ["Findings"] } as Record<string, unknown> | null,
  updated: [] as Array<[string, string[]]>,
};
mock.module("next/headers", { namedExports: { cookies: async () => ({ get: () => ({ value: "sess" }) }) } });
mock.module("@/lib/auth", { namedExports: { verifySession: async () => st.session, sessionCookieName: () => "session", ROLES: ["ADMIN", "SECOPS", "VIEWER"] } });
mock.module("@/lib/server-audit", { namedExports: { recordServerAuditEvent: async () => {} } });
mock.module("@/lib/users", { namedExports: {
  updateRole: async () => null, setStatus: async () => null, updatePlan: async () => null, deleteUser: async () => false,
  sanitize: (u: Record<string, unknown>) => ({ id: u.id, modules: u.modules }),
  findByEmail: async () => ({ id: "u-admin", email: "admin@a.test", role: "ADMIN", tenantId: "t-a" }),
  findById: async () => st.target,
  updateModules: async (id: string, m: string[]) => { st.updated.push([id, m]); return { ...st.target, modules: m }; },
} });

const put = async (body: unknown, id = "u2") => (await import("../app/api/auth/users/[id]/route")).PUT(
  new Request(`http://localhost/api/auth/users/${id}`, { method: "PUT", body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
const reset = () => { st.session = { email: "admin@a.test", role: "ADMIN", tenantId: "t-a" }; st.target = { id: "u2", email: "t@a.test", role: "VIEWER", tenantId: "t-a", modules: ["Findings"] }; st.updated = []; };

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
