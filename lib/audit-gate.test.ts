import test from "node:test";
import assert from "node:assert/strict";
import { auditUnavailableResponse, requireAuditEvent } from "./audit-gate";

const row = { type: "user.invited", resource: "session", metadata: { invited: "a@example.invalid" } };

function deps(status: number | Error, calls: Array<{ url: string; body: unknown }> = []) {
  return {
    goApi: "http://api.invalid",
    fetch: async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      if (status instanceof Error) throw status;
      return { status };
    },
  };
}

// The BFF performs a privileged change only when the record is confirmed. This mirrors the route pattern:
//   const gate = await requireAuditEvent(...); if (!gate.ok) return auditUnavailableResponse(); change();
async function guardedChange(status: number | Error): Promise<{ changed: boolean; res: Response | null }> {
  let changed = false;
  const gate = await requireAuditEvent(row, "tok", "rid-1", deps(status));
  if (!gate.ok) return { changed, res: auditUnavailableResponse("rid-1") };
  changed = true;
  return { changed, res: null };
}

test("a 202 from client-event lets the change proceed", async () => {
  const calls: Array<{ url: string; body: unknown }> = [];
  const gate = await requireAuditEvent(row, "tok", "rid-1", deps(202, calls));
  assert.deepEqual(gate, { ok: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://api.invalid/api/audit/client-event");
  assert.deepEqual(calls[0].body, { ...row, mandatory: true });
});

test("every answer other than 202 aborts the change", async () => {
  for (const status of [200, 201, 204, 400, 401, 403, 404, 500, 502, 503]) {
    const { changed, res } = await guardedChange(status);
    assert.equal(changed, false, `status ${status} must not allow the change`);
    assert.equal(res?.status, 503);
  }
});

test("a network failure or timeout aborts the change", async () => {
  const { changed, res } = await guardedChange(new Error("socket hang up"));
  assert.equal(changed, false);
  assert.equal(res?.status, 503);
});

test("the refusal says plainly that nothing was done and carries the request id", async () => {
  const res = auditUnavailableResponse("rid-9");
  assert.equal(res.status, 503);
  assert.equal(res.headers.get("X-Request-ID"), "rid-9");
  const body = (await res.json()) as { error: string; message: string };
  assert.equal(body.error, "audit_unavailable");
  assert.match(body.message, /not performed/);
});
