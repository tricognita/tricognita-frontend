import { test } from "node:test";
import assert from "node:assert/strict";
import { CHANGE_KINDS, CHANGE_LABEL, changesPath, detailText, parseChanges, parseInventoryAt, parseScans, pickScans, scanNote, unsureText } from "./inventory-changes";

const scan = (id: string, over = {}) => ({ scan_id: id, observed_at: "2026-12-26T10:00:00Z", engine: "native-aws", full_scope: true, had_gaps: false, resources: 2, ...over });
const change = (over = {}) => ({ id: "r1", kind: "added", resource_id: "logs", resource_name: "", resource_type: "bucket", region: "us-east-1", details: [], details_total: 0, ...over });
const page = (over = {}) => ({ from: scan("a"), to: scan("b"), counts: { added: 1, removed: 0, changed: 0, unsure: 0 }, changes: [change()], next_cursor: null, ...over });

test("a page of changes is read, with the id standing in for a missing name", () => {
  const p = parseChanges(page());
  assert.equal(p.changes[0].name, "logs");
  assert.deepEqual(p.counts, { added: 1, removed: 0, changed: 0, unsure: 0 });
});

test("an unreadable or unknown answer is an error, never an empty difference", () => {
  const bad = [null, {}, page({ changes: null }), page({ counts: { added: 1 } }), page({ changes: [change({ kind: "gone" })] }), page({ from: null })];
  for (const b of bad) assert.throws(() => parseChanges(b), Error, JSON.stringify(b));
  assert.throws(() => parseScans({}));
  assert.throws(() => parseInventoryAt({ snapshot: scan("a"), resources: [{ id: "x", resource_id: "x", resource_name: "x", resource_type: "t", region: "r", state: "gone" }], next_cursor: null }));
});

test("unsure is never worded as added or removed", () => {
  assert.equal(CHANGE_LABEL.unsure, "Cannot tell");
  for (const r of ["earlier_scan_did_not_look", "earlier_scan_did_not_confirm", "later_scan_did_not_confirm", "other", null]) {
    assert.match(unsureText(r), /may |not known/);
  }
  assert.equal(CHANGE_KINDS.length, 4);
});

test("differences read as sentences", () => {
  assert.equal(detailText({ field: "answer", check: "Bucket is encrypted", before: "FAIL", after: "PASS" }), "Bucket is encrypted: failed before, passed now");
  assert.equal(detailText({ field: "tags", check: "", before: "", after: "" }), "Tags changed");
  assert.equal(detailText({ field: "name", check: "", before: "a", after: "b" }), "Name: a before, b now");
});

test("a partial or incomplete scan says so", () => {
  const [full, partial, gaps] = parseScans({ snapshots: [scan("a"), scan("b", { full_scope: false }), scan("c", { had_gaps: true })] });
  assert.equal(scanNote(full), null);
  assert.match(scanNote(partial)!, /part of the account/);
  assert.match(scanNote(gaps)!, /could not read everything/);
});

test("the last two scans are compared unless two valid ones are chosen in order", () => {
  const s = parseScans({ snapshots: ["c", "b", "a"].map((x) => scan(x)) }); // newest first
  const ids = (f: string, t: string) => pickScans(s, f, t)?.map((x) => x.id);
  assert.deepEqual(ids("", ""), ["b", "c"]);
  assert.deepEqual(ids("a", "c"), ["a", "c"]);
  assert.deepEqual(ids("a", "b"), ["a", "b"]);
  assert.deepEqual(ids("c", "b"), ["a", "b"], "the earlier scan must be earlier");
  assert.deepEqual(ids("x", "a"), ["b", "c"]);
  assert.equal(pickScans(s.slice(0, 1), "", ""), null);
  assert.equal(pickScans([], "", ""), null);
});

test("the filter and cursor go to the API", () => {
  assert.equal(changesPath("acc", "a", "b", "removed", "n"), "/api/cloud/inventory/changes?account=acc&from=a&to=b&limit=50&kind=removed&cursor=n");
});
