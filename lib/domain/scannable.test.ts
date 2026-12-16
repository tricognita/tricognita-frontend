import test from "node:test";
import assert from "node:assert/strict";
import { canStartScan } from "./status";

test("a readable account can start a scan, even when some controls lack a permission", () => {
  assert.equal(canStartScan("CONNECTED"), true);
  // Readable, but some controls come back Not assessed (missing permission): scanning it is still meaningful.
  assert.equal(canStartScan("PERMISSION_FAILURE"), true);
  assert.equal(canStartScan("PERMISSION_PARTIAL"), true);
});

test("a saved account awaiting its first verifying scan can start one (hosted AWS roles are verified by the scan)", () => {
  assert.equal(canStartScan("CONNECTING"), true);
});

test("an unreadable or disabled account cannot start a scan", () => {
  for (const c of ["SCAN_FAILURE", "DISCONNECTED"] as const) assert.equal(canStartScan(c), false, c);
});
