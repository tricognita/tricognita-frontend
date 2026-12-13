import test from "node:test";
import assert from "node:assert/strict";
import type { Finding, Resource } from "@/lib/domain";
import { EXPORT_ATTRIBUTION } from "./attribution";
import { csvCell, findingRows, toCsv, toJson } from "./export-findings";

const f = {
  id: "TC-DATA-02::r1", controlId: "TC-DATA-02", resourceId: "r1", title: "Public, \"open\" bucket", severity: "HIGH",
  status: "OPEN", firstSeenAt: "2026-12-04T06:00:00Z", lastSeenAt: "2026-12-04T07:00:00Z", remediationSteps: [],
  observed: "=HYPERLINK(\"http://x\")", expected: "blocked",
} as unknown as Finding;
const r = { id: "r1", label: "tricoe2eweak", regionLabel: "eastasia" } as unknown as Resource;

test("AUD-27: the export has one row per finding shown, with the same values", () => {
  const rows = findingRows([f], [r]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].resource, "tricoe2eweak");
  const json = JSON.parse(toJson(rows, "2026-12-05T00:00:00Z"));
  assert.equal(json.count, 1);
  assert.equal(json.findings[0].id, f.id);
  assert.equal(json.attribution, EXPORT_ATTRIBUTION);
  assert.match(json.attribution, /tricognita\.com\/legal\/open-source/);
});

test("CSV quotes commas and quotes and neutralises formulas", () => {
  assert.equal(csvCell("a,b"), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell("=1+1"), "'=1+1");
  assert.equal(csvCell("-2"), "'-2");
  assert.equal(csvCell("@SUM(A1)"), "'@SUM(A1)");
  const csv = toCsv(findingRows([f], [r]));
  assert.ok(csv.startsWith("id,controlId,title"));
  assert.ok(csv.includes(`"'=HYPERLINK(""http://x"")"`));
  const lines = csv.trim().split("\r\n");
  assert.equal(lines.length, 3);
  assert.equal(lines[2], `# ${EXPORT_ATTRIBUTION}`);
  assert.ok(lines[1].startsWith("TC-DATA-02::r1,"));
});
