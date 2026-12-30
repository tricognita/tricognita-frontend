import test from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "./client";
import { fetchFrameworkScores, fetchIndiaCoverage, scoreLabel, toFrameworkScores, toIndiaCoverage } from "./compliance";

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

test("india coverage parses valid reference counts and rejects malformed shapes", () => {
  const valid = {
    total_implemented: 678,
    rbi_mapped: 42,
    dpdp_mapped: 31,
    attribution: "Mapping metadata derived from upstream check catalogue.",
    note: "Reference counts only; not a certification.",
  };
  assert.deepEqual(toIndiaCoverage(valid), {
    totalImplemented: 678,
    rbiMapped: 42,
    dpdpMapped: 31,
    attribution: valid.attribution,
    note: valid.note,
  });
  for (const bad of [
    null,
    [],
    {},
    { ...valid, total_implemented: -1 },
    { ...valid, rbi_mapped: 679 },
    { ...valid, dpdp_mapped: "31" },
    { ...valid, attribution: null },
    { ...valid, note: undefined },
  ]) {
    assert.equal(toIndiaCoverage(bad), null, JSON.stringify(bad));
  }
});

test("fetchIndiaCoverage returns null on 404 and throws on malformed or failed answers", async () => {
  const prev = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          total_implemented: 100,
          rbi_mapped: 10,
          dpdp_mapped: 8,
          attribution: "Reference metadata",
          note: "Not a certification.",
        }),
        { status: 200 },
      )) as typeof fetch;
    const got = await fetchIndiaCoverage();
    assert.equal(got?.totalImplemented, 100);
    assert.equal(got?.rbiMapped, 10);
    assert.equal(got?.dpdpMapped, 8);

    globalThis.fetch = (async () => new Response("{}", { status: 404 })) as typeof fetch;
    assert.equal(await fetchIndiaCoverage(), null);

    globalThis.fetch = (async () => new Response(JSON.stringify({ total_implemented: 10 }), { status: 200 })) as typeof fetch;
    await assert.rejects(fetchIndiaCoverage());

    globalThis.fetch = (async () => new Response("{}", { status: 502 })) as typeof fetch;
    await assert.rejects(fetchIndiaCoverage());
  } finally {
    globalThis.fetch = prev;
  }
});

test("fetchFrameworkScores parses valid scores and fails closed on malformed 200 or 502/503", async () => {
  const prev = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ compliance: [row()] }), { status: 200 })) as typeof fetch;
    const got = await fetchFrameworkScores();
    assert.equal(got.length, 1);
    assert.equal(scoreLabel(got[0]), "99%");
    assert.equal(got[0].notAssessed, 10);

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ overall_score: 100 }), { status: 200 })) as typeof fetch;
    await assert.rejects(
      () => fetchFrameworkScores(),
      (err: unknown) => err instanceof ApiError && err.status === 502,
    );

    for (const status of [502, 503] as const) {
      globalThis.fetch = (async () => new Response("{}", { status })) as typeof fetch;
      await assert.rejects(
        () => fetchFrameworkScores(),
        (err: unknown) => err instanceof ApiError && err.status === status,
      );
    }
  } finally {
    globalThis.fetch = prev;
  }
});
