import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { ApiError, apiPost, isDeniedError } from "./client";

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
