/**
 * Regression guard for the over-claims removed on 2026-12-06 (sales
 * materials review, section 1). Scans every marketing source file so a
 * removed claim cannot return unnoticed.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOTS = [join(process.cwd(), "app", "(marketing)"), join(process.cwd(), "lib", "marketing")];
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}
const SRC = ROOTS.flatMap(files).map((f) => ({ f, t: readFileSync(f, "utf8").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "") }));

const BANNED: [RegExp, string][] = [
  [/other than the proposer|other than the person who proposed|cannot approve their own/i, "unverified separation of approval duties"],
  [/applies a bounded fix|applies approved,? bounded fixes?|applies bounded fixes|makes the approved change itself/i, "software applies fixes (item 1)"],
  [/arn:aws:iam|read-only IAM role/i, "AWS role / account root (items 2, 10)"],
  [/Scheduled re-checks flag|re-checks? (controls )?on a schedule/i, "scheduled re-checks in present tense (item 3)"],
  [/expanded rapidly|being expanded rapidly|Google Cloud (is )?launching/i, "Google Cloud expansion claim (item 8)"],
  [/tamper[- ]proof|independently verifiable/i, "forbidden evidence claim (item 5)"],
  [/prowler|scoutsuite|steampipe|cloudsploit|trivy|checkov/i, "upstream scanner named"],
  [/SOC 2 Type II|AWS Bedrock/i, "unsupported claim (item 13)"],
];

test("removed over-claims do not return", () => {
  for (const { f, t } of SRC) for (const [re, why] of BANNED) {
    // Attribution is mandatory on this single legal page. Other claims remain guarded.
    const source = f === join(ROOTS[0], "legal", "open-source", "page.tsx") && why === "upstream scanner named"
      ? t.replace(/prowler/gi, "") : t;
    assert.ok(!re.test(source), `${f.replace(process.cwd(), "")}: ${why}`);
  }
});

test("the registry keeps unvalidated Azure, Google Cloud and fixes out of Launching", () => {
  const reg = readFileSync(join(process.cwd(), "lib", "marketing", "capabilities.ts"), "utf8");
  for (const id of ["evaluation-azure", "evaluation-gcp", "fixes-azure", "fixes-aws"]) {
    const block = reg.slice(reg.indexOf(`id: "${id}"`), reg.indexOf("summary:", reg.indexOf(`id: "${id}"`)));
    assert.match(block, /publicState: "planned"/, `${id} must be planned`);
  }
});
