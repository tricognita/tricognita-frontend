import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CHANGE_WHO_MULTIPLE_EVENTS_TEXT,
  CHANGE_WHO_NONE_FOUND_TEXT,
  CHANGE_WHO_REASONS,
  CHANGE_WHO_SINGLE_EVENT_TEXT,
  CHANGE_WHO_TRUNCATED_TEXT,
  changeWhoNotKnownText,
  changeWhoPath,
  changeWhoReasonText,
  changeWhoSummaryText,
  isChangeWhoPath,
  parseChangeWho,
  validateChangeWho,
} from "./change-attribution";

const ID = "11111111-1111-4111-8111-111111111111";
const ACC = "22222222-2222-4222-8222-222222222222";
const FROM = "33333333-3333-4333-8333-333333333333";
const TO = "44444444-4444-4444-8444-444444444444";

const snap = (scanId: string, observedAt: string) => ({
  scan_id: scanId,
  observed_at: observedAt,
  engine: "native-aws",
  full_scope: true,
  had_gaps: false,
  resources: 10,
});

const ev = (over: Record<string, unknown> = {}) => ({
  time: "2026-12-26T10:05:00Z",
  event_name: "PutBucketPolicy",
  who: "arn:aws:iam::123456789012:user/example",
  source_ip: "198.51.100.1",
  user_agent: "aws-cli/2.0",
  ...over,
});

const base = (over: Record<string, unknown> = {}) => ({
  change_id: ID,
  resource_id: "example-bucket",
  resource_name: "example-bucket",
  region: "us-east-1",
  from: snap(FROM, "2026-12-26T09:00:00Z"),
  to: snap(TO, "2026-12-26T11:00:00Z"),
  state: "found",
  period_complete: true,
  truncated: false,
  events: [ev()],
  ...over,
});

test("path matcher accepts only UUID change ids and path builder lowercases parameters", () => {
  assert.equal(isChangeWhoPath(`inventory/changes/${ID}/who`), true);
  assert.equal(isChangeWhoPath(`inventory/changes/${ID.toUpperCase()}/who`), true);
  for (const bad of [
    "inventory/changes/who",
    "inventory/changes/not-a-uuid/who",
    `inventory/changes/${ID}`,
    `inventory/changes/${ID}/who/extra`,
    "inventory/changes/../who",
  ]) {
    assert.equal(isChangeWhoPath(bad), false, bad);
  }
  assert.equal(
    changeWhoPath(ID.toUpperCase(), ACC.toUpperCase(), FROM, TO),
    `/api/cloud/inventory/changes/${ID}/who?account=${ACC}&from=${FROM}&to=${TO}`,
  );
});

test("parses valid found, none_found and not_known answers and keeps server event order", () => {
  const found = parseChangeWho(
    base({
      truncated: true,
      period_complete: false,
      reason: "period_not_read",
      events: [
        ev({ time: "2026-12-26T10:30:00Z", event_name: "DeleteBucketPolicy", error_code: "AccessDenied" }),
        ev({ time: "2026-12-26T10:05:00Z", event_name: "PutBucketPolicy" }),
      ],
    }),
  );
  assert.equal(found.state, "found");
  assert.equal(found.periodComplete, false);
  assert.equal(found.truncated, true);
  assert.deepEqual(found.events.map((e) => e.eventName), ["DeleteBucketPolicy", "PutBucketPolicy"]);
  assert.equal(found.events[0].errorCode, "AccessDenied");
  assert.equal(found.events[1].errorCode, null);

  const none = parseChangeWho(base({ state: "none_found", period_complete: true, events: [] }));
  assert.equal(none.state, "none_found");
  assert.equal(none.events.length, 0);

  const unknown = parseChangeWho(
    base({ state: "not_known", reason: "cloudtrail_not_assessed", source_reason: "access_denied", period_complete: false, events: [] }),
  );
  assert.equal(unknown.state, "not_known");
  assert.equal(unknown.reason, "cloudtrail_not_assessed");
  assert.equal(unknown.sourceReason, "access_denied");
});

test("rejects malformed or inconsistent answers", () => {
  const bad = [
    null,
    [],
    {},
    base({ state: "maybe" }),
    base({ events: [] }),
    base({ state: "none_found", period_complete: false, events: [] }),
    base({ state: "none_found", period_complete: true, events: [ev()] }),
    base({ state: "not_known", period_complete: true, events: [] }),
    base({ state: "not_known", period_complete: false, events: [ev()] }),
    base({ period_complete: "yes" }),
    base({ truncated: "no" }),
    base({ from: null }),
    base({ events: [ev({ error_code: 123 })] }),
  ];
  for (const b of bad) {
    assert.notEqual(validateChangeWho(b), null, JSON.stringify(b));
    assert.throws(() => parseChangeWho(b), Error, JSON.stringify(b));
  }
});

test("summary copy matches required wording and never says nobody for not_known", () => {
  const multi = parseChangeWho(base({ events: [ev(), ev({ event_name: "PutBucketAcl" })] }));
  assert.equal(
    changeWhoSummaryText(multi),
    CHANGE_WHO_MULTIPLE_EVENTS_TEXT,
  );
  assert.equal(
    CHANGE_WHO_MULTIPLE_EVENTS_TEXT,
    "These recorded actions touched this resource between the two scans. The product does not decide which one was the cause.",
  );

  const single = parseChangeWho(base({ events: [ev()] }));
  assert.equal(changeWhoSummaryText(single), CHANGE_WHO_SINGLE_EVENT_TEXT);

  const none = parseChangeWho(base({ state: "none_found", period_complete: true, events: [] }));
  assert.equal(changeWhoSummaryText(none), CHANGE_WHO_NONE_FOUND_TEXT);
  assert.match(CHANGE_WHO_TRUNCATED_TEXT, /50/);

  const reasons: readonly string[] = [...CHANGE_WHO_REASONS, "other_reason", ""];
  assert.equal(CHANGE_WHO_REASONS.length, 6);
  for (const r of reasons) {
    const msg = changeWhoNotKnownText(r);
    assert.match(msg, /not known/i, r);
    assert.doesNotMatch(msg, /nobody/i, r);
    assert.ok(changeWhoReasonText(r).length > 10, r);
  }
  assert.match(changeWhoReasonText("cloudtrail_not_assessed", "access_denied"), /Access denied/);
  assert.match(changeWhoReasonText("cloudtrail_not_assessed", "vendor_detail"), /vendor_detail/);
});
