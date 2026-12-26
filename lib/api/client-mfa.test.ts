import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { ApiError, apiDelete, apiPost, apiSend, isDeniedError } from "./client";
import { approveRemediation, requestRemediationRollback } from "./remediation";

afterEach(() => mock.restoreAll());
const answer = (status: number, body: string) => mock.method(globalThis, "fetch", async () => new Response(body, { status }));
const refusal = (p: Promise<unknown>) => p.then(() => assert.fail("not refused"), (e: unknown) => e as ApiError);

test("a refusal for a missing second factor says how to continue; any other refusal stays about authorisation", async () => {
  answer(403, '{"error":"mfa_required"}');
  const mfa = await refusal(apiPost("/x", "approve a fix"));
  assert.equal(mfa.code, "mfa_required");
  assert.match(mfa.message, /^To approve a fix, sign in with your authenticator code\./);
  assert.equal(isDeniedError(mfa), true);
  mock.restoreAll();
  answer(403, '{"error":"remediation_role_required"}');
  assert.equal((await refusal(apiPost("/x", "approve a fix"))).message, "not authorised to approve a fix");
  mock.restoreAll();
  answer(403, "<html>");
  assert.equal((await refusal(apiPost("/x", "approve a fix"))).message, "not authorised to approve a fix");
});

test("every way to change something explains a missing second factor and keeps the real status", async () => {
  const calls = [
    () => apiPost("/x", "do this"),
    () => apiSend("POST", "/x", "do this", {}),
    () => apiDelete("/x", "do this"),
    () => approveRemediation("r1"),
    () => requestRemediationRollback("r1"),
  ];
  for (const status of [401, 403]) {
    for (const call of calls) {
      answer(status, '{"error":"mfa_required"}');
      const e = await refusal(call());
      assert.deepEqual([e.status, e.code], [status, "mfa_required"]);
      assert.match(e.message, /sign in with your authenticator code/);
      mock.restoreAll();
    }
  }
  answer(500, '{"error":"mfa_required"}');
  assert.doesNotMatch((await refusal(approveRemediation("r1"))).message, /authenticator/); // not a refusal
  mock.restoreAll();
  answer(403, '{"error":{"detail":"denied"}}');
  assert.equal((await refusal(apiPost("/x", "do this"))).code, undefined);
});

test("a full plan or a suspended organisation shows the server's own words", async () => {
  for (const code of ["plan_limit_reached", "tenant_suspended"]) {
    mock.restoreAll();
    answer(403, JSON.stringify({ error: code, message: "What to do." }));
    const e = await refusal(apiSend("POST", "/x", "invite this user", {}));
    assert.deepEqual([e.status, e.code, e.message], [403, code, "What to do."]);
  }
  mock.restoreAll();
  answer(403, '{"error":"plan_limit_reached"}');
  assert.equal((await refusal(apiSend("POST", "/x", "invite this user", {}))).message, "not authorised to invite this user");
});
