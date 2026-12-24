import test from "node:test";
import assert from "node:assert/strict";
import { userChangeAudits } from "./user-change-audit";
import { requireAuditEvent } from "./audit-gate";
import { readFileSync } from "node:fs";

const suspended = { role: "VIEWER", status: "deactivated" };
const gated = (change: Parameters<typeof userChangeAudits>[1], current = { role: "ADMIN", status: "active" }) =>
  userChangeAudits("u1", change, current).map((a) => a.privileged);

test("the current role and status never decide whether a record is required (a concurrent change can make them stale)", () => {
  for (const role of ["ADMIN", "SECOPS", "SOC_LEAD", "AUDITOR", "VIEWER", "CLIENT", "MYSTERY"]) {
    for (const status of ["active", "invite", "deactivated"]) {
      const current = { role, status };
      assert.deepEqual(gated({ role: "VIEWER" }, current), [true], `role from ${role}/${status}`);
      assert.deepEqual(gated({ status: "active" }, current), [true], `activate from ${role}/${status}`);
      assert.deepEqual(gated({ status: "invite" }, current), [true], `invite from ${role}/${status}`);
      assert.deepEqual(gated({ status: "deactivated" }, current), [false], `deactivate from ${role}/${status}`);
    }
  }
});

test("plan and modules changes need their record; an empty change needs none", () => {
  assert.deepEqual(gated({ plan: "enterprise" }), [true]);
  assert.deepEqual(gated({ modules: ["x"] }), [true]);
  assert.deepEqual(gated({}), []);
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
