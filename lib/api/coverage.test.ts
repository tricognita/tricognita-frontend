import { test } from "node:test";
import assert from "node:assert/strict";
import { latestScans, parseParts, partState, summariseChecks } from "./coverage";
import type { Coverage, Scan } from "./scans";

const part = { capability: "KSPM", summary: "x", accounts_assessed: 1, accounts_total: 2, as_of: "2026-01-01T00:00:00Z" };
const scan = (id: string, account: string, status: string, day: number, over = {}) =>
  ({ id, cloudAccountId: account, status, engine: "e1", createdAt: `2026-01-0${day}T00:00:00Z`, simulated: false, ...over }) as unknown as Scan;

test("a part is assessed only when every connected account was", () => {
  const state = (o: object) => partState(parseParts({ capabilities: [{ ...part, ...o }] })[0]).label;
  assert.equal(state({ accounts_assessed: 0, accounts_total: 1, accounts_partly: 1 }), "Partly assessed");
  assert.equal(state({}), "Partly: 1 of 2 accounts");
  assert.equal(state({ accounts_assessed: 2 }), "Assessed");
  assert.equal(state({ accounts_assessed: 0 }), "Not assessed");
  assert.equal(state({ accounts_assessed: 0, accounts_total: 0 }), "No account connected");
  assert.equal(parseParts({ capabilities: [part] })[0].name, "Kubernetes");
  assert.equal(parseParts({ capabilities: [{ ...part, capability: "New" }] })[0].name, "New");
});

test("an unreadable answer is an error", () => {
  for (const b of [null, {}, { capabilities: [] }, { capabilities: [null] }, { capabilities: [{ ...part, accounts_total: undefined }] }, { capabilities: [{ ...part, accounts_assessed: 3 }] }]) assert.throws(() => parseParts(b));
});

test("checks without a result are counted by reason; an empty record is unknown", () => {
  const c = (verdicts: Array<[string, string | null]>, expected = verdicts.length) => ({ counts: {}, expected, checks: verdicts.map(([verdict, reason], i) => ({ checkId: `${i}`, verdict, reason })) }) as Coverage;
  const s = summariseChecks(c([["PASS", null], ["FAIL", null], ["MUTED", null], ["NOT_ASSESSED", "permission_denied"], ["NOT_ASSESSED", "permission_denied"], ["ERROR", "scanner_failed"], ["UNKNOWN", null]], 9));
  assert.equal(s?.withResult, 3);
  assert.equal(s?.total, 9);
  assert.equal(s?.reasons.reduce((n, r) => n + r.checks, 0), 6);
  assert.match(s?.reasons[0].text ?? "", /refused access/);
  assert.equal(summariseChecks(c([])), null);
});

test("each account shows its latest completed scan, a later failure, and accounts without one stay listed", () => {
  const rows = latestScans([
    scan("old", "a", "completed", 1), scan("new", "a", "completed", 2), scan("bad", "a", "failed", 3), scan("other", "a", "completed", 1, { engine: "e2" }),
    scan("b1", "b", "failed", 1), scan("sim", "c", "completed", 5, { simulated: true }), scan("gone", "", "completed", 5),
  ], ["a", "b", "c"]);
  const by = Object.fromEntries(rows.map((r) => [r.key, [r.scan?.id ?? null, r.laterFailure?.id ?? null]]));
  assert.deepEqual(by, { "a|e1": ["new", "bad"], "a|e2": ["other", null], "b|e1": [null, "b1"], c: [null, null] });
});
