import test from "node:test";
import assert from "node:assert/strict";
import { classifyUserChange, userChangeAudits } from "./user-change-audit";
import { requireAuditEvent } from "./audit-gate";
import { readFileSync } from "node:fs";

const viewer = { role: "VIEWER", status: "active" };
const admin = { role: "ADMIN", status: "active" };
const suspended = { role: "VIEWER", status: "deactivated" };

test("promotion is privileged", () => {
  assert.equal(classifyUserChange({ role: "ADMIN" }, viewer), "privileged");
  assert.equal(classifyUserChange({ role: "SECOPS" }, viewer), "privileged");
});

test("demotion is authority-reducing", () => {
  assert.equal(classifyUserChange({ role: "VIEWER" }, admin), "reducing");
  assert.equal(classifyUserChange({ role: "AUDITOR" }, { role: "SECOPS", status: "active" }), "reducing");
});

test("a lower-ranked role that gains a capability is privileged", () => {
  // SOC_LEAD cannot view credentials; both of these can.
  assert.equal(classifyUserChange({ role: "CLOUD_ENGINEER" }, { role: "SOC_LEAD", status: "active" }), "privileged");
  assert.equal(classifyUserChange({ role: "DEVSECOPS" }, { role: "SOC_LEAD", status: "active" }), "privileged");
});

test("lateral or unknown role moves are privileged", () => {
  assert.equal(classifyUserChange({ role: "FINOPS_ANALYST" }, { role: "AUDITOR", status: "active" }), "privileged");
  assert.equal(classifyUserChange({ role: "MYSTERY" }, admin), "privileged");
});

test("reactivation is privileged, deactivation is reducing", () => {
  assert.equal(classifyUserChange({ status: "invite" }, { role: "ADMIN", status: "deactivated" }), "privileged");
  assert.equal(classifyUserChange({ status: "active" }, suspended), "privileged");
  assert.equal(classifyUserChange({ status: "deactivated" }, viewer), "reducing");
  assert.equal(classifyUserChange({ status: "invite" }, viewer), "reducing");
});

test("plan and modules changes are privileged", () => {
  assert.equal(classifyUserChange({ plan: "enterprise" }, viewer), "privileged");
  assert.equal(classifyUserChange({ modules: ["x"] }, viewer), "privileged");
});

test("a mixed PATCH is privileged if any part is, and an empty one is none", () => {
  assert.equal(classifyUserChange({ role: "VIEWER", status: "deactivated" }, admin), "reducing");
  assert.equal(classifyUserChange({ role: "VIEWER", plan: "free" }, admin), "privileged");
  assert.equal(classifyUserChange({}, admin), "none");
});

test("audit events carry the new event types", () => {
  const types = userChangeAudits("u1", { role: "ADMIN", plan: "free", modules: [], status: "active" }, suspended).map((a) => a.type);
  assert.deepEqual(types, ["role.changed", "user.plan_changed", "user.modules_changed", "user.status_changed"]);
});

test("requireAuditEvent sends mandatory:true and aborts on non-202", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const mk = (status: number) => ({
    goApi: "http://api.invalid",
    fetch: async (_u: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return { status };
    },
  });
  assert.deepEqual(await requireAuditEvent({ type: "role.changed" }, "t", "r", mk(202)), { ok: true });
  assert.equal(bodies[0].mandatory, true);
  const res = await requireAuditEvent({ type: "role.changed" }, "t", "r", mk(503));
  assert.equal(res.ok, false);
});

// bff-upstream.ts and server-audit.ts cannot be imported under node --test (env validation, server-only), so the
// best-effort path is checked at source level: only the fail-closed gate may mention the mandatory flag.
test("the best-effort path sends no mandatory field", () => {
  assert.doesNotMatch(readFileSync(new URL("./bff-upstream.ts", import.meta.url), "utf8"), /mandatory/);
  const server = readFileSync(new URL("./server-audit.ts", import.meta.url), "utf8");
  const record = server.slice(server.indexOf("export async function recordServerAuditEvent"), server.indexOf("export async function requireServerAuditEvent"));
  assert.doesNotMatch(record, /mandatory/);
});
