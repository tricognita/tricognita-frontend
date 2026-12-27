import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "./client";
import {
  allSourcesRead,
  emptyDetectionsText,
  groupSourceStates,
  linkedAssetHref,
  normalizeSeverity,
  parseRetentionDraft,
  planDetectionGet,
  planDetectionsList,
  planDetectionStatusUpdate,
  planThreatSettingsUpdate,
  settingsErrorText,
  sourceReasonLabel,
  statusErrorText,
  validateDetectionDetail,
  validateDetectionsPage,
  validateThreatSettings,
  type ThreatDetection,
  type ThreatSourceState,
} from "./threats";

const ID = "11111111-1111-4111-8111-111111111111";
const CONN = "22222222-2222-4222-8222-222222222222";

const state = (over: Partial<ThreatSourceState> = {}): ThreatSourceState => ({
  connection_id: CONN,
  source: "cloudtrail",
  region: "us-east-1",
  state: "assessed",
  last_event_at: "2026-12-20T10:00:00Z",
  last_collected_at: "2026-12-20T10:05:00Z",
  ...over,
});

const detection = (over: Partial<ThreatDetection> = {}): ThreatDetection => ({
  id: ID,
  connection_id: CONN,
  source: "cloudtrail",
  rule_id: "ct_root_login",
  rule_version: 1,
  severity: "high",
  title: "Root sign-in without MFA",
  principal: "root (account ending 9012)",
  resources: ["arn:aws:iam::••••9012:root"],
  region: "us-east-1",
  first_seen_at: "2026-12-20T09:00:00Z",
  last_seen_at: "2026-12-20T10:00:00Z",
  event_count: 2,
  status: "open",
  status_updated_at: null,
  ...over,
});

test("query planner keeps allowed filters and refuses invalid ones", () => {
  const ok = planDetectionsList("http://x/api/threats/detections?status=open&severity=HIGH&source=cloudtrail&q=root&limit=25&extra=drop");
  assert.deepEqual(ok, { ok: true, path: "/api/threats/detections?status=open&severity=high&source=cloudtrail&q=root&limit=25" });

  for (const qs of ["status=dismissed", "severity=huge", "source=other", "limit=0", "limit=201", "cursor=bad!", `q=${"a".repeat(101)}`]) {
    const res = planDetectionsList(`http://x/api/threats/detections?${qs}`);
    assert.equal(res.ok, false, qs);
    if (!res.ok) assert.equal(res.status, 400, qs);
  }
});

test("validators accept complete payloads and reject incomplete or unknown shapes", () => {
  const page = {
    detections: [detection()],
    next_cursor: null,
    counts: { open: 1, closed: 0 },
    assessment_state: "assessed",
    source_states: [state()],
  };
  assert.equal(validateDetectionsPage(page), null);
  assert.notEqual(validateDetectionsPage({}), null);
  assert.notEqual(validateDetectionsPage({ ...page, detections: [{ ...detection(), status: "ignored" }] }), null);
  assert.notEqual(validateDetectionsPage({ ...page, source_states: undefined }), null);
  assert.notEqual(validateDetectionsPage({ ...page, counts: { open: -1, closed: 0 } }), null);

  const detail = {
    detection: detection({ status: "closed", status_reason: "Expected test", status_updated_by: "user@example.com", status_updated_at: "2026-12-20T11:00:00Z" }),
    events: [
      {
        id: ID,
        event_id: "evt-1",
        source: "cloudtrail",
        event_time: "2026-12-20T10:00:00Z",
        event_name: "ConsoleLogin",
        event_source: "signin.amazonaws.com",
        region: "us-east-1",
        principal: "root",
        source_ip: "198.51.100.1",
        user_agent: "browser",
        resources: [],
      },
    ],
    events_truncated: false,
    linked_principal: null,
    linked_resources: [{ id: ID, resource_type: "AwsS3Bucket", name: "example-bucket", region: "us-east-1", state: "present" }],
    links_truncated: false,
    assessment_state: "assessed",
    source_states: [state()],
  };
  assert.equal(validateDetectionDetail(detail), null);
  assert.notEqual(validateDetectionDetail({ ...detail, events_truncated: "no" }), null);
  assert.notEqual(validateDetectionDetail({ ...detail, linked_resources: [{}] }), null);

  assert.equal(validateThreatSettings({ retention_days: 90, min_days: 7, max_days: 365, updated_at: null }), null);
  assert.notEqual(validateThreatSettings({ retention_days: 6, min_days: 7, max_days: 365, updated_at: null }), null);
  assert.notEqual(validateThreatSettings({ retention_days: 400, min_days: 7, max_days: 365, updated_at: null }), null);
});

test("reason labels explain unread states in plain words and never hide unknown text", () => {
  assert.equal(sourceReasonLabel("access_denied"), "Access denied");
  assert.equal(sourceReasonLabel("too_many_events"), "Too many events, so only the newest were read");
  assert.equal(sourceReasonLabel("event_limit_reached"), "Too many events, so only the newest were read");
  assert.equal(sourceReasonLabel("not_enabled"), "Not turned on");
  assert.equal(sourceReasonLabel("stopped_early"), "Stopped early");
  assert.equal(sourceReasonLabel("api_error"), "Error");
  assert.equal(sourceReasonLabel("custom_vendor_note"), "custom_vendor_note");
  assert.equal(sourceReasonLabel(""), "No reason recorded");
});

test("source grouping and empty text stay honest about unread regions", () => {
  const unread = state({ source: "cloudtrail", region: "us-west-2", state: "not_assessed", reason: "access_denied" });
  const off = state({ source: "guardduty", region: "eu-west-1", state: "not_assessed", reason: "not_enabled" });
  const unknown = state({ source: "guardduty", region: "eu-central-1", state: "unknown_state", reason: "error" });

  assert.equal(allSourcesRead("assessed", [state()]), true);
  assert.equal(allSourcesRead("not_assessed", [state()]), false);
  assert.equal(allSourcesRead("assessed", []), false);
  assert.equal(allSourcesRead("assessed", [state(), unread]), false);
  assert.equal(allSourcesRead("assessed", [state(), unknown]), false);

  const grouped = groupSourceStates([off, unread, state()]);
  assert.equal(grouped.length, 1);
  assert.deepEqual(grouped[0].sources.map((s) => s.label), ["CloudTrail", "GuardDuty"]);
  assert.deepEqual(grouped[0].sources[0].read.map((r) => r.region), ["us-east-1"]);
  assert.equal(grouped[0].sources[0].notRead[0].reason, "Access denied");
  assert.equal(grouped[0].sources[1].notRead[0].reason, "Not turned on");

  assert.equal(emptyDetectionsText("not_assessed", [], false).title, "No scan has read CloudTrail yet");
  assert.equal(emptyDetectionsText("assessed", [state()], false).title, "No detections in what was read");
  const partial = emptyDetectionsText("not_assessed", [state(), unread, off], false);
  assert.notEqual(partial.title, "No detections in what was read");
  assert.match(partial.description, /CloudTrail in us-west-2 \(access denied\)/);
  assert.match(partial.description, /GuardDuty in eu-west-1 \(not turned on\)/);
});

test("status, retention, asset link, severity and error helpers behave strictly", () => {
  assert.equal(planDetectionGet("bad-id").ok, false);
  assert.deepEqual(planDetectionGet(ID), { ok: true, path: `/api/threats/detections/${ID}` });
  assert.deepEqual(planDetectionStatusUpdate(ID, { status: "closed", reason: "  Verified test  ", extra: 1 }), {
    ok: true,
    path: `/api/threats/detections/${ID}`,
    body: JSON.stringify({ status: "closed", reason: "Verified test" }),
  });
  assert.equal(planDetectionStatusUpdate(ID, { status: "closed", reason: "   " }).ok, false);
  assert.equal(planDetectionStatusUpdate(ID, { status: "closed", reason: "x".repeat(501) }).ok, false);
  assert.equal(planDetectionStatusUpdate(ID, { status: "open", reason: "bad\0text" }).ok, false);

  assert.deepEqual(planThreatSettingsUpdate({ retention_days: 30, tenant_id: "other" }), {
    ok: true,
    path: "/api/threats/settings",
    body: JSON.stringify({ retention_days: 30 }),
  });
  assert.equal(planThreatSettingsUpdate({ retention_days: 6 }).ok, false);
  assert.equal(planThreatSettingsUpdate({ retention_days: 366 }).ok, false);
  assert.equal(planThreatSettingsUpdate({ retention_days: 30.5 }).ok, false);

  assert.equal(parseRetentionDraft("7"), 7);
  assert.equal(parseRetentionDraft("365"), 365);
  assert.equal(parseRetentionDraft("6"), null);
  assert.equal(parseRetentionDraft("366"), null);
  assert.equal(parseRetentionDraft("12a"), null);

  assert.equal(normalizeSeverity("HIGH"), "high");
  assert.equal(normalizeSeverity("mystery"), "unknown");
  assert.equal(linkedAssetHref({ id: ID, name: "example-bucket" }), "/dashboard/assets?q=example-bucket");

  assert.match(statusErrorText(new ApiError(400, "x", "invalid_reason")), /Enter a reason/);
  assert.match(statusErrorText(new ApiError(503, "x", "audit_unavailable")), /auditing is unavailable/);
  assert.match(settingsErrorText(new ApiError(403, "x", "mfa_required")), /two-step verification/);
  assert.match(settingsErrorText(new Error("offline")), /could not confirm/);
});
