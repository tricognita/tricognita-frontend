/** Screen behaviour for risk exceptions: who sees Approve/Revoke, how PENDING is labelled, the 180-day rule. */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ExceptionsList } from "@/lib/product/ExceptionsList";
import {
  activeExceptions,
  checkExceptionDraft,
  latestExpiryDate,
  mayApproveException,
  mayRevokeException,
  pastExceptions,
  type Exception,
} from "@/lib/domain";

const base: Exception = {
  id: "e1", controlId: "TC-NET-03", resourceIds: [], reason: "Legacy agent cannot use IMDSv2.", owner: "Priya@x.test",
  requestedBy: "Priya@x.test", createdAt: "2026-12-01T00:00:00Z", expiresAt: "2027-02-01T00:00:00Z", state: "PENDING",
};
const render = (e: Exception[], props: Record<string, unknown>) =>
  renderToStaticMarkup(React.createElement(ExceptionsList, { exceptions: e, controls: [], resources: [], onApprove: () => {}, onRevoke: () => {}, ...props }));

test("PENDING is labelled Awaiting approval and sits with the active list, not the past one", () => {
  const list = [base, { ...base, id: "e2", state: "ACTIVE" as const }, { ...base, id: "e3", state: "REVOKED" as const }, { ...base, id: "e4", state: "EXPIRED" as const }];
  assert.deepEqual(activeExceptions(list).map((e) => e.id).sort(), ["e1", "e2"]);
  assert.deepEqual(pastExceptions(list).map((e) => e.id).sort(), ["e3", "e4"]);
  assert.match(render([base], { canManage: false }), /Awaiting approval/);
});

test("Approve is hidden from the requester (case-insensitive) and shown to another manager", () => {
  assert.equal(mayApproveException(base, "priya@x.test ", true), false);
  assert.equal(mayApproveException(base, "arun@x.test", true), true);
  assert.equal(mayApproveException(base, "arun@x.test", false), false);
  assert.equal(mayApproveException({ ...base, state: "ACTIVE" }, "arun@x.test", true), false);
  assert.doesNotMatch(render([base], { canManage: true, viewerEmail: "priya@x.test" }), />Approve</);
  assert.match(render([base], { canManage: true, viewerEmail: "arun@x.test" }), />Approve</);
});

test("Revoke is for managers on a pending or active record only; read-only roles see no actions", () => {
  assert.match(render([base], { canManage: true, viewerEmail: "priya@x.test" }), />Revoke</);
  assert.equal(mayRevokeException({ ...base, state: "REVOKED" }, true), false);
  assert.equal(mayRevokeException({ ...base, state: "EXPIRED" }, true), false);
  const html = render([base], { canManage: false, viewerEmail: "arun@x.test" });
  assert.doesNotMatch(html, />Approve</);
  assert.doesNotMatch(html, />Revoke</);
});

test("the expiry may be at most 180 days ahead and never in the past", () => {
  const now = Date.parse("2026-12-17T12:00:00Z");
  const draft = { controlId: "TC-NET-03", reason: "a valid reason here" };
  assert.equal(latestExpiryDate(now), "2027-06-15");
  const last = checkExceptionDraft({ ...draft, expiresOn: "2027-06-15" }, now);
  assert.deepEqual(last.errors, {});
  assert.ok(Date.parse(last.expiresAt!) <= now + 180 * 86_400_000, "clamped inside the limit");
  assert.match(checkExceptionDraft({ ...draft, expiresOn: "2027-06-16" }, now).errors.expiresOn!, /180 days/);
  assert.match(checkExceptionDraft({ ...draft, expiresOn: "2026-12-16" }, now).errors.expiresOn!, /future/);
  assert.ok(checkExceptionDraft({ ...draft, expiresOn: "" }, now).errors.expiresOn);
  assert.deepEqual(checkExceptionDraft({ ...draft, expiresOn: "2026-12-17" }, now).errors, {});
});

test("the reason must be 10 to 2000 characters after trimming, and a control is required", () => {
  const now = Date.parse("2026-12-17T12:00:00Z");
  const at = (reason: string, controlId = "TC-NET-03") => checkExceptionDraft({ controlId, reason, expiresOn: "2027-01-01" }, now).errors;
  assert.ok(at("too short").reason, "9 characters");
  assert.ok(at("   short    ").reason, "trimmed");
  assert.equal(at("1234567890").reason, undefined);
  assert.equal(at("x".repeat(2000)).reason, undefined);
  assert.ok(at("x".repeat(2001)).reason);
  assert.ok(at("1234567890", "").controlId);
});
