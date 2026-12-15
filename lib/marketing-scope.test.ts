/**
 * /product#scope honesty guardrails: cloud support wording must agree with the
 * capability registry, and nothing here may name the upstream scanner or claim
 * what is not verified.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { CLOUDS, capabilityById } from "./marketing/capabilities";
import { cloudSupport, registryOffersCloud, MANUAL_VS_AUTOMATED, DATA_HANDLED, ENGINE_STATUS, NOT_CLAIMED } from "./marketing/scope";

test("cloud support wording agrees with the registry", () => {
  const rows = cloudSupport();
  assert.equal(rows.length, CLOUDS.length);
  for (const r of rows) {
    assert.equal(r.level === "supported", registryOffersCloud(r.cloud), `${r.cloud.id}: scope wording and registry disagree`);
  }
  assert.equal(rows.find((r) => r.cloud.id === "aws")!.level, "supported");
  assert.equal(rows.find((r) => r.cloud.id === "azure")!.level, "not-yet-available");
  assert.equal(rows.find((r) => r.cloud.id === "gcp")!.level, "not-supported");
});

test("no automated fix, scheduled re-check, unvalidated Azure or GCP evaluation is claimed as available", () => {
  for (const id of ["evaluation-azure", "evaluation-gcp", "fixes-azure", "fixes-aws"]) {
    assert.equal(capabilityById(id)!.publicState, "planned", `${id} must stay planned until verified`);
  }
  const auto = MANUAL_VS_AUTOMATED.filter((w) => /automated fixes|scheduled/i.test(w.task));
  assert.ok(auto.length >= 2);
  for (const w of auto) assert.equal(w.who, "Not offered");
});

test("scope copy never names the upstream scanner and makes no unsupported promise", () => {
  const text = [ENGINE_STATUS, ...DATA_HANDLED, ...NOT_CLAIMED, ...MANUAL_VS_AUTOMATED.flatMap((w) => [w.task, w.note])].join("\n");
  assert.ok(!/prowler|scoutsuite|scout suite|steampipe|cloudsploit|checkov|trivy|open[- ]source scanner/i.test(text));
  assert.ok(!/SOC 2 (Type|certified|compliant)|ISO 27001 certified|99\.\d|SLA (of|guarantee)/i.test(text));
});

test("the product page renders the scope section and links to it", () => {
  const page = readFileSync(join(process.cwd(), "app", "(marketing)", "product", "page.tsx"), "utf8");
  assert.ok(page.includes('id="scope"'));
  for (const sym of ["cloudSupport()", "MANUAL_VS_AUTOMATED", "DATA_HANDLED", "NOT_CLAIMED", "ENGINE_STATUS"]) {
    assert.ok(page.includes(sym), `/product does not render ${sym}`);
  }
});
