import test from "node:test";
import assert from "node:assert/strict";
import { canStartScan } from "./status";

test("a readable account can start a scan, even when some controls lack a permission", () => {
  assert.equal(canStartScan("CONNECTED"), true);
  // Readable, but some controls come back Not assessed (missing permission): scanning it is still meaningful.
  assert.equal(canStartScan("PERMISSION_FAILURE"), true);
});

test("an unreadable, disabled or never-verified account cannot start a scan", () => {
  for (const c of ["SCAN_FAILURE", "DISCONNECTED", "CONNECTING"] as const) assert.equal(canStartScan(c), false, c);
});
