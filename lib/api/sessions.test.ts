import { test } from "node:test";
import assert from "node:assert/strict";
import { describeDevice, isSessionId, parseSessions } from "./sessions";

const row = { session_id: "s_0123456789abcdef0123456789abcdef", sub: "a@example.com", ip: "203.0.113.7", issued_at: "2026-01-01T00:00:00Z", last_seen: "2026-01-02T00:00:00Z", current: true,
  ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36" };

test("sessions are read from the wire", () => {
  assert.deepEqual(parseSessions({ sessions: [row] }), [{ id: row.session_id, current: true, device: "Chrome on Windows", ip: "203.0.113.7", signedInAt: row.issued_at, lastActiveAt: row.last_seen }]);
  assert.equal(parseSessions({ sessions: [{ ...row, current: undefined }] })[0].current, false);
});

test("an unreadable list is an error, never an empty list", () => {
  for (const bad of [null, {}, { sessions: null }, { sessions: [{}] }, { sessions: [null] }, { sessions: [{ ...row, session_id: "../x" }] }]) assert.throws(() => parseSessions(bad));
});

test("devices are named, and an unknown one is shown as sent", () => {
  assert.equal(describeDevice("Mozilla/5.0 (Windows NT 10.0) AppleWebKit Chrome/130 Safari/537 Edg/130"), "Edge on Windows");
  assert.equal(describeDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile Safari/604.1"), "Safari on iPhone");
  assert.equal(describeDevice("Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko Firefox/130.0"), "Firefox on Linux");
  assert.equal(describeDevice("curl/8.5.0"), "curl/8.5.0");
  assert.equal(describeDevice(""), "Unknown device");
});

test("only ids that cannot leave their path are accepted", () => {
  for (const ok of [row.session_id, "0b0e7a52-8d2f-4c5e-9f0e-1d2c3b4a5968"]) assert.equal(isSessionId(ok), true);
  for (const bad of ["", "..", "a/b", "a%2fb", "x".repeat(200)]) assert.equal(isSessionId(bad), false);
});
