/**
 * An API failure must never present synthetic demo data as customer
 * information. The two legacy pages below used to swap in the bundled
 * "Hexgrid Inc." dataset when their API call failed (labelled only by a small
 * status dot). They now show an explicit error state.
 *
 * Source-level guard: it proves the fallback cannot come back by accident, not
 * how the page renders. Rendered behaviour is covered by the browser
 * acceptance cases (see FEATURE_ACCEPTANCE_MATRIX).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const PAGES = [
  "app/dashboard/(legacy)/compliance/page.tsx",
  "app/dashboard/(legacy)/findings-legacy/page.tsx",
];

for (const page of PAGES) {
  const src = readFileSync(join(process.cwd(), page), "utf8");

  test(`${page} does not import demo data`, () => {
    assert.doesNotMatch(src, /@\/lib\/demo-data/);
    assert.doesNotMatch(src, /\bDEMO_[A-Z_]+\b/);
  });

  test(`${page} has no reference-data fallback path`, () => {
    assert.doesNotMatch(src, /useReferenceData/);
    assert.doesNotMatch(src, /Hexgrid/i);
    assert.match(src, /loadFailed/);
  });
}
