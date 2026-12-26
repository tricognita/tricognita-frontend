// Route-handler tests for POST /api/auth/users (invite): the real handler runs; the cookie store, session, user store and
// audit sink are replaced. deliverInvitation is the real one so the delivery status is the real closed set. Synthetic data.
import { test, mock } from "node:test";
import assert from "node:assert/strict";

type Session = { email: string; role: string; tenantId: string; jti: string; exp: number } | null;
const st = {
  session: null as Session,
  invite: (async (u: Record<string, unknown>) => ({ id: "u1", ...u })) as (u: Record<string, unknown>) => Promise<unknown>,
  invited: [] as Array<Record<string, unknown>>,
  audits: [] as Array<{ action: string; detail: Record<string, unknown> }>,
  gated: [] as string[], auditRefuses: false, listError: null as string | null,
};
mock.module("next/headers", { namedExports: { cookies: async () => ({ get: () => ({ value: "sess" }) }) } });
mock.module("@/lib/auth", { namedExports: { verifySession: async () => st.session, sessionCookieName: () => "session", ROLES: ["ADMIN", "SECOPS", "VIEWER"] } });
mock.module("@/lib/users", {
  namedExports: {
    listUsers: async () => { if (st.listError) throw new Error(st.listError); return []; },
    inviteUser: async (u: Record<string, unknown>) => { st.invited.push(u); return st.invite(u); },
    sanitize: (u: Record<string, unknown>) => ({ id: u.id, email: u.email, role: u.role, modules: u.modules }),
  },
});
mock.module("@/lib/server-audit", { namedExports: {
  requireServerAuditEvent: async (_s: unknown, action: string) => { st.gated.push(action); return st.auditRefuses ? Response.json({ error: "audit_unavailable" }, { status: 503 }) : null; },
  recordServerAuditEvent: async (_s: unknown, action: string, detail: Record<string, unknown>) => { st.audits.push({ action, detail }); } } });
mock.module("@/lib/notify", { namedExports: { sendPlainEmail: async () => { throw new Error("no provider in this test"); } } });

const admin = (tenantId = "t-a"): NonNullable<Session> => ({ email: "admin@a.test", role: "ADMIN", tenantId, jti: "j", exp: Math.floor(Date.now() / 1000) + 600 });
const good = { email: "New.User@Example.Invalid", name: "New User", role: "VIEWER" };
const post = async (body: unknown) => (await import("../app/api/auth/users/route")).POST(new Request("http://localhost/api/auth/users", { method: "POST", body: JSON.stringify(body) }));
const reset = () => { st.session = admin(); st.invited = []; st.audits = []; st.gated = []; st.auditRefuses = false; st.listError = null; st.invite = async (u) => ({ id: "u1", ...u }); delete process.env.APP_BASE_URL; };

test("no session 401; non-admin 403; nothing is created", async () => {
  reset(); st.session = null;
  assert.equal((await post(good)).status, 401);
  st.session = { ...admin(), role: "SECOPS" };
  assert.equal((await post(good)).status, 403);
  assert.equal(st.invited.length, 0);
});

test("validation: bad email, short name, bad role, bad plan, unknown module are 400 and create nothing", async () => {
  reset();
  for (const [body, err] of [
    [{ ...good, email: "nope" }, "invalid_email"], [{ ...good, name: "A" }, "invalid_name"], [{ ...good, role: "ROOT" }, "invalid_role"],
    [{ ...good, plan: "gold" }, "invalid_plan"], [{ ...good, modules: ["Findings", "Nope"] }, "invalid_modules"],
  ] as const) {
    const r = await post(body);
    assert.equal(r.status, 400); assert.equal((await r.json()).error, err);
  }
  assert.equal(st.invited.length, 0);
});

test("success without APP_BASE_URL: 201, account created with the role default modules (no Settings/Users), delivery not_configured and audited", async () => {
  reset();
  const r = await post(good);
  assert.equal(r.status, 201);
  const j = await r.json();
  assert.equal(j.invitation.status, "not_configured");
  assert.equal(st.invited[0].email, "new.user@example.invalid");
  const mods = st.invited[0].modules as string[];
  assert.equal(mods.length, 14); assert.ok(!mods.includes("Settings") && !mods.includes("Users"));
  assert.equal(st.audits[0].action, "user.invited");
  assert.equal(st.audits[0].detail.delivery, "not_configured");
});

test("an explicit valid module list is stored as sent", async () => {
  reset();
  assert.equal((await post({ ...good, modules: ["Findings"] })).status, 201);
  assert.deepEqual(st.invited[0].modules, ["Findings"]);
});

test("duplicate email is 409 email_exists", async () => {
  reset(); st.invite = async () => { throw new Error("email_exists"); };
  const r = await post(good);
  assert.equal(r.status, 409); assert.equal((await r.json()).error, "email_exists");
});

test("an unexpected failure is 500 invite_failed and never echoes the internal message", async () => {
  reset(); st.invite = async () => { throw new Error("connect ECONNREFUSED 10.1.2.3:5432 user=svc"); };
  const r = await post(good);
  assert.equal(r.status, 500);
  const text = JSON.stringify(await r.json());
  assert.ok(text.includes("invite_failed")); assert.ok(!/ECONNREFUSED|10\.1\.2\.3|svc/.test(text));
});

test("the invitation is recorded before it exists: a refused record is 503 and creates nothing", async () => {
  reset(); st.auditRefuses = true;
  assert.equal((await post(good)).status, 503);
  assert.deepEqual(st.gated, ["user.invited"]);
  assert.equal(st.invited.length, 0);
});

test("over the seat limit is 403 plan_limit_reached with the seat-limit message, not a 500", async () => {
  reset(); st.invite = async () => { throw new Error("plan_limit_reached"); };
  const r = await post(good);
  assert.equal(r.status, 403);
  assert.deepEqual(await r.json(), { error: "plan_limit_reached", message: "Your plan's user limit is reached. Deactivate a user, or contact Tricognita support to raise the limit." });
});

test("a suspended organisation: listing and inviting are 403 tenant_suspended; any other list failure is not hidden", async () => {
  const { GET } = await import("../app/api/auth/users/route");
  reset(); st.listError = "tenant_suspended"; st.invite = async () => { throw new Error("tenant_suspended"); };
  for (const r of [await GET(), await post(good)]) {
    assert.equal(r.status, 403); assert.equal((await r.json()).error, "tenant_suspended");
  }
  st.listError = "boom";
  await assert.rejects(GET(), /boom/);
});
