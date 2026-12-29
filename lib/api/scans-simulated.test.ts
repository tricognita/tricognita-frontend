import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { adaptResult, adaptScan, isSimulated, SIMULATED_TEXT } from "./scans";
import { ApiError } from "./client";
import { AWS_NOT_IN_BETA } from "./cloud-onboarding";
import { EngineLabel, SimulatedBadge, SimulatedNotice } from "../../app/dashboard/(product)/scans/ScanBits";
import { AWS_SCANS_OFF } from "../../app/dashboard/(product)/scans/StartScanPanel";

// Synthetic data only.
const BASE = { id: "0b9d2c5e-6f43-4b8a-9d10-7a1f3e2c4b55", status: "completed", engine: "x", provider: "azure" };
const RES = { engine: "x", engine_check_id: "chk_1", rule_id: "TR-1", verdict: "PASS", severity: "low" };

test("simulated: the flag or the +simulated suffix marks a scan; a real run is not marked", () => {
  assert.equal(adaptScan({ ...BASE, engine_version: "5.0", simulated: true })?.simulated, true);
  assert.equal(adaptScan({ ...BASE, engine_version: "5.0+simulated" })?.simulated, true);
  assert.equal(adaptScan({ ...BASE, engine_version: "5.0", simulated: false })?.simulated, false);
  assert.equal(adaptScan({ ...BASE, engine_version: "5.0" })?.simulated, false);
  assert.equal(isSimulated("true", "5.0"), false);
  assert.equal(adaptResult({ ...RES, engine_version: "5.0+simulated" })?.simulated, true);
  assert.equal(adaptResult({ ...RES, engine_version: "5.0" })?.simulated, false);
});

test("simulated: the label and notice render for simulated, nothing for a real run", () => {
  const on = renderToStaticMarkup(createElement(SimulatedBadge, { simulated: true }));
  assert.match(on, /Simulated/);
  assert.equal(renderToStaticMarkup(createElement(SimulatedBadge, { simulated: false })), "");
  const note = renderToStaticMarkup(createElement(SimulatedNotice, { simulated: true }));
  assert.match(note, /not an assessment of a real cloud account/);
  assert.equal(renderToStaticMarkup(createElement(SimulatedNotice, { simulated: false })), "");
  assert.ok(/not an assessment of a real cloud account/.test(SIMULATED_TEXT));
});

test("honest copy: the engine id is never shown and the AWS-off state is stated", () => {
  const html = renderToStaticMarkup(createElement(EngineLabel, { engine: "prowler", version: "5.0" }));
  assert.ok(!/prowler/i.test(html));
  assert.match(html, /Extended scan engine/);
  assert.match(AWS_SCANS_OFF, /AWS scans are not available/);
  assert.doesNotMatch(AWS_SCANS_OFF, /Azure accounts can be scanned/i);
  assert.match(AWS_SCANS_OFF, /Azure evaluation is currently paused/i);
  assert.equal(new ApiError(403, "x", AWS_NOT_IN_BETA).code, AWS_NOT_IN_BETA);
});

test("honest copy: no scan UI source names the upstream scanner", () => {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(n) && !/\.test\./.test(n)) files.push(p);
    }
  };
  walk(join(process.cwd(), "app/dashboard/(product)/scans"));
  files.push(join(process.cwd(), "lib/api/scans.ts"));
  assert.ok(files.length > 5);
  for (const f of files) assert.ok(!/prowler/i.test(readFileSync(f, "utf8")), `${f} names the upstream scanner`);
});
