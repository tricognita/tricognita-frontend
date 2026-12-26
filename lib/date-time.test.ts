/** How a moment is written relative to now. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatRelative } from "@/lib/ui/DateTime";

const now = Date.parse("2026-12-26T12:00:00Z");

test("recent moments are counted, before and after now", () => {
  assert.equal(formatRelative("2026-12-26T11:59:40Z", now), "just now");
  assert.equal(formatRelative("2026-12-26T09:00:00Z", now), "3h ago");
  assert.equal(formatRelative("2026-12-29T12:00:00Z", now), "in 3d");
});

test("a moment 30 days away or more is a plain date, without 'ago' or 'in'", () => {
  assert.equal(formatRelative("2026-11-16T12:00:00Z", now), "16 Nov 2026");
  assert.equal(formatRelative("2027-02-24T12:00:00Z", now), "24 Feb 2027");
});
