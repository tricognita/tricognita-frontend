import test from "node:test";
import assert from "node:assert/strict";
import { scoreLabel, toFrameworkScores } from "./compliance";

const row = (over: Record<string, unknown> = {}) => ({
  framework: "CIS 1.5", score: 99.9, total_controls: 1010, controls_assessed: 1000, controls_unassessed: 10,
  controls_passing: 999, controls_failing: 1, computed_at: "2026-12-24T00:00:00Z", ...over,
});

test("a score never reads better than it is", () => {
  const [a, b] = toFrameworkScores({ compliance: [row({ framework: "SOC 2", score: 0, controls_passing: 0, controls_failing: 0 }), row()] })!;
  assert.equal(scoreLabel(a), "99%"); // one failure: not 100%
  assert.equal(a.notAssessed, 10);
  assert.equal(scoreLabel(b), "Not assessed"); // an API before the null score answers 0
  assert.equal(scoreLabel(toFrameworkScores({ compliance: [row({ score: null, controls_passing: 0, controls_failing: 0 })] })![0]), "Not assessed");
});

test("the score and the counts must agree", () => {
  const rounded = toFrameworkScores({ compliance: [row({ score: 100, controls_passing: 19999 })] })![0];
  assert.equal(scoreLabel(rounded), "99%");
  assert.equal(toFrameworkScores({ compliance: [row({ score: null })] }), null);
});

test("an answer in another shape is refused, not read as a number", () => {
  assert.deepEqual(toFrameworkScores({ compliance: [] }), []);
  for (const body of [null, {}, { overall_score: 80, frameworks: {} }, { compliance: [null] },
    { compliance: [row({ score: 101 })] }, { compliance: [row({ score: "80" })] }, { compliance: [row({ controls_unassessed: undefined })] },
    { compliance: [row({ computed_at: "x" })] }]) {
    assert.equal(toFrameworkScores(body), null, JSON.stringify(body));
  }
});
