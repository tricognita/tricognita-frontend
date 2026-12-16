import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { LEGAL_LINKS } from "./marketing/site";

const read = (path: string) => readFileSync(path, "utf8");

test("onboarding delegates credentials to the Azure-first product flow", () => {
  const page = read("app/onboarding/page.tsx");
  assert.match(page, /href="\/dashboard\/cloud-accounts"/);
  assert.doesNotMatch(page, /arn:aws|Security Admin|client_secret|will run|will email/i);
  const panel = read("app/dashboard/(product)/cloud-accounts/ConnectAccountPanel.tsx");
  assert.doesNotMatch(panel, /useState<Provider>\("azure"\)/);
  assert.match(panel, /defaultConnectProvider\(providers, awsEnabled\)/);
  assert.doesNotMatch(panel, /One region per connection/);
  assert.match(panel, /TricognitaAuditRole/);
  assert.match(panel, /All enabled regions/);
  // AWS stays disabled unless the environment enables it; the API gate remains authoritative.
  assert.match(panel, /disabled=\{busy \|\| \(p === "aws" && !awsEnabled\)\}/);
  assert.match(panel, /const awsEnabled = awsConnectEnabled\(\);/);
});

test("the attribution destination is discoverable and identifies the licence and adapted material", () => {
  const href = "/legal/open-source";
  assert.ok(LEGAL_LINKS.some(link => link.href === href));
  assert.ok(read("app/(marketing)/security/page.tsx").includes(href));
  const page = read("app/(marketing)/legal/open-source/page.tsx");
  for (const term of ["Prowler", "Toni de la Fuente", "LICENSE-2.0", "remediation guidance"]) {
    assert.ok(page.includes(term), term);
  }
});
