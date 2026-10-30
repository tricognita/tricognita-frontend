import { test } from "node:test";
import assert from "node:assert/strict";
import {
  adaptDelivery,
  adaptDeliveryPage,
  explainDelivery,
  reasonProblem,
  redriveErrorMessage,
  STATUS_LABEL,
  DELIVERY_STATUSES,
} from "./alert-deliveries";

const ROW = {
  id: "6f1e7c3a-0b6d-4c1f-9d55-1a2b3c4d5e6f",
  routeId: "11111111-2222-3333-4444-555555555555",
  routeName: "Ops Slack",
  routeType: "slack",
  eventType: "finding.created",
  status: "failed",
  attempts: 3,
  createdAt: "2026-10-30T10:00:00Z",
  finishedAt: "2026-10-30T10:05:00Z",
  nextAttemptAt: null,
  errorCategory: "http_4xx",
  httpClass: "4xx",
  redrivable: true,
  requiresDuplicateConfirmation: false,
};

test("labels: Delivered belongs to delivered alone", () => {
  assert.deepEqual(
    DELIVERY_STATUSES.map((s) => STATUS_LABEL[s]),
    ["Queued", "Sending", "Delivered", "Failed", "Uncertain"],
  );
  for (const s of DELIVERY_STATUSES) if (s !== "delivered") assert.notEqual(STATUS_LABEL[s], "Delivered");
});

test("a well-formed row is adapted field for field", () => {
  const d = adaptDelivery(ROW);
  assert.ok(d);
  assert.equal(d.status, "failed");
  assert.equal(d.routeName, "Ops Slack");
  assert.equal(d.finishedAt, "2026-10-30T10:05:00Z");
  assert.equal(d.nextAttemptAt, null);
  assert.equal(d.redrivable, true);
});

test("a row with an unknown status or no id is dropped, never relabelled", () => {
  assert.equal(adaptDelivery({ ...ROW, status: "sent" }), null);
  assert.equal(adaptDelivery({ ...ROW, id: "" }), null);
  assert.equal(adaptDelivery(null), null);
  assert.equal(adaptDelivery([]), null);
  assert.deepEqual(adaptDeliveryPage({ deliveries: [ROW, { ...ROW, id: "x", status: "ok" }], nextCursor: "abc" }).deliveries.length, 1);
});

test("redrivable and duplicate confirmation cannot be claimed by a state that does not allow them", () => {
  assert.equal(adaptDelivery({ ...ROW, status: "delivered", redrivable: true })?.redrivable, false);
  assert.equal(adaptDelivery({ ...ROW, status: "pending", redrivable: true })?.redrivable, false);
  assert.equal(adaptDelivery({ ...ROW, status: "failed", requiresDuplicateConfirmation: true })?.requiresDuplicateConfirmation, false);
  assert.equal(adaptDelivery({ ...ROW, status: "uncertain", redrivable: true, requiresDuplicateConfirmation: true })?.requiresDuplicateConfirmation, true);
});

test("a page keeps the cursor, and treats a missing one as the end", () => {
  assert.equal(adaptDeliveryPage({ deliveries: [], nextCursor: "c1" }).nextCursor, "c1");
  assert.equal(adaptDeliveryPage({ deliveries: [], nextCursor: null }).nextCursor, null);
  assert.deepEqual(adaptDeliveryPage({}), { deliveries: [], nextCursor: null });
});

test("explanations follow the category and fall back generically", () => {
  const maybe = explainDelivery({ status: "uncertain", errorCategory: "timeout" });
  assert.match(maybe.meaning, /may have received/);
  assert.match(maybe.action, /duplicate/);
  assert.match(explainDelivery({ status: "failed", errorCategory: "dial_failed" }).meaning, /did not reach/);
  assert.match(explainDelivery({ status: "failed", errorCategory: "http_4xx" }).action, /Fix the route configuration/);
  assert.match(explainDelivery({ status: "failed", errorCategory: "route_disabled" }).meaning, /disabled/);
  assert.match(explainDelivery({ status: "failed", errorCategory: "route_missing" }).meaning, /deleted/);
  const unknown = explainDelivery({ status: "failed", errorCategory: "something_new" });
  assert.match(unknown.meaning, /not delivered/);
  assert.doesNotMatch(unknown.meaning, /something_new/);
  assert.match(explainDelivery({ status: "uncertain", errorCategory: null }).meaning, /may have received/);
  assert.doesNotMatch(explainDelivery({ status: "pending", errorCategory: null }).meaning, /delivered/i);
});

test("reason length is 10..300 after trimming", () => {
  assert.ok(reasonProblem("too short"));
  assert.ok(reasonProblem("   123456789   "));
  assert.equal(reasonProblem("1234567890"), null);
  assert.equal(reasonProblem("x".repeat(300)), null);
  assert.ok(reasonProblem("x".repeat(301)));
});

test("redrive errors map to safe sentences", () => {
  assert.match(redriveErrorMessage(400, "reason_required"), /10 to 300/);
  assert.match(redriveErrorMessage(403, "mfa_required"), /two-step/);
  assert.match(redriveErrorMessage(403, "forbidden"), /administrator/);
  assert.match(redriveErrorMessage(403), /administrator/);
  assert.match(redriveErrorMessage(404, "not_found"), /no longer exists/);
  assert.match(redriveErrorMessage(409, "duplicate_risk_confirmation_required"), /duplicate/);
  assert.match(redriveErrorMessage(409, "not_redrivable", "delivered"), /now delivered/);
  assert.match(redriveErrorMessage(409, "not_redrivable", "pending"), /now queued/);
  assert.match(redriveErrorMessage(409, "not_redrivable", "weird<script>"), /cannot be sent again/);
  assert.match(redriveErrorMessage(429), /Too many/);
  assert.match(redriveErrorMessage(500), /Refresh the list/);
  assert.match(redriveErrorMessage(0), /not known/);
});
