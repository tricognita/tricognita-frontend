import { test } from "node:test";
import assert from "node:assert/strict";
import { decideRefresh, type RefreshProfile } from "./refresh-policy";

const tok = { iat: 1000, role: "VIEWER" as const, tenantId: "t", mfa: true };
const prof = (o: Partial<RefreshProfile> = {}): RefreshProfile => ({ role: "VIEWER", tenantId: "t", mustReset: false, mfaEnrolRequired: false, sessionsValidAfter: 0, ...o });
const never = async (): Promise<RefreshProfile | null> => { throw new Error("must not be called"); };

test("other identity sources keep the old behaviour and never call Go", async () => {
  assert.deepEqual(await decideRefresh(tok, undefined, never), { kind: "ok", role: "VIEWER", tenantId: "t", mustReset: false, mfaEnrol: false, mfa: true, notBefore: 0 });
  assert.deepEqual(await decideRefresh(tok, "legacy", never), { kind: "ok", role: "VIEWER", tenantId: "t", mustReset: false, mfaEnrol: false, mfa: true, notBefore: 0 });
});

test("postgres: a refresh token issued before an MFA reset is revoked, one issued after is not", async () => {
  assert.deepEqual(await decideRefresh(tok, "postgres", async () => prof({ sessionsValidAfter: 1001 })), { kind: "revoked", reason: "session_voided_by_mfa_reset" });
  assert.equal((await decideRefresh(tok, "postgres", async () => prof({ sessionsValidAfter: 1000 }))).kind, "ok");
  assert.equal((await decideRefresh(tok, "postgres", async () => prof({ sessionsValidAfter: 0 }))).kind, "ok");
});

test("postgres: a deleted or deactivated account cannot refresh", async () => {
  assert.deepEqual(await decideRefresh(tok, "postgres", async () => null), { kind: "revoked", reason: "account_gone" });
});

test("postgres: a Go outage is unavailable, not a sign-out", async () => {
  assert.deepEqual(await decideRefresh(tok, "postgres", async () => { throw new Error("identity profile upstream 503"); }), { kind: "unavailable" });
});

test("postgres: the new session carries the CURRENT forced-change and forced-enrolment state, role and tenant", async () => {
  const d = await decideRefresh(tok, "postgres", async () => prof({ mustReset: true, role: "AUDITOR", tenantId: "t2" }));
  assert.deepEqual(d, { kind: "ok", role: "AUDITOR", tenantId: "t2", mustReset: true, mfaEnrol: false, mfa: true, notBefore: 0 });
});

test("postgres: a pending enrolment strips the old MFA claim — password-only strength", async () => {
  const d = await decideRefresh(tok, "postgres", async () => prof({ mfaEnrolRequired: true }));
  assert.deepEqual(d, { kind: "ok", role: "VIEWER", tenantId: "t", mustReset: false, mfaEnrol: true, mfa: false, notBefore: 0 });
});

test("postgres: the new session is issued no earlier than the reset", async () => {
  const d = await decideRefresh(tok, "postgres", async () => prof({ sessionsValidAfter: 1000 }));
  assert.equal(d.kind === "ok" && d.notBefore, 1000);
});
