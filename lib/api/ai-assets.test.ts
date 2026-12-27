import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AiInventoryView } from "@/lib/product/AiInventoryView";
import { aiAssetsPath, kindLabel, parseAiInventory } from "./ai-assets";

const acct = { connection_id: "c1", ref: "••••9012", not_assessed_reason: null, region_list_reason: null };
const asset = {
  id: "kb-1", kind: "bedrock_knowledge_base", name: "DEMO_kb", connection_id: "c1", state: "present",
  last_seen_at: "2026-01-02T00:00:00Z", links: ["ds-1"], links_not_assessed_reason: null,
};
const read = { connection_id: "c1", kind: "bedrock_agent", state: "ASSESSED", reason: null, simulated: false };
const unread = { ...read, kind: "bedrock_flow", state: "NOT_ASSESSED", reason: "access_denied" };
const inv = (over: object = {}, accounts: object[] = [acct]) =>
  parseAiInventory({ accounts, regions: [{ region: "us-east-1", assets: [asset], coverage: [read], ...over }] });
const render = (i: ReturnType<typeof inv>, region = "") =>
  renderToStaticMarkup(React.createElement(AiInventoryView, { inventory: i, region, accountName: () => "DEMO_account" }));

test("an unreadable answer is an error", () => {
  for (const bad of [null, {}, { accounts: [], regions: null }]) assert.throws(() => parseAiInventory(bad));
  assert.throws(() => inv({ assets: [{ ...asset, state: "gone" }] }));
  assert.throws(() => inv({ coverage: [{ ...read, state: "MAYBE" }] }));
});

test("assets are listed by region with kind, name, state and links", () => {
  const html = render(inv());
  for (const s of ["us-east-1", "Bedrock knowledge base", "DEMO_kb", "Present", "ds-1"]) assert.ok(html.includes(s), s);
});

test("an unread kind is not assessed with its reason, never none", () => {
  const html = render(inv({ assets: [], coverage: [read, unread] }));
  assert.match(html, /Not assessed/);
  assert.match(html, /AWS refused the read/);
  assert.match(html, /Bedrock flow/);
  assert.doesNotMatch(html, /None:/);
});

test("none is said only when every kind of the region was read", () => {
  assert.match(render(inv({ assets: [] })), /None: every kind was read/);
});

test("an account that was not read is said, and an empty inventory is not called none", () => {
  const html = render(parseAiInventory({ accounts: [{ ...acct, not_assessed_reason: "not_scanned" }], regions: [] }));
  assert.match(html, /no scan has read it yet/);
  assert.match(html, /does not mean there are none/);
  assert.match(render(inv({}, [{ ...acct, region_list_reason: "throttled" }])), /regions not shown here are unknown/);
});

test("the region filter shows one region; the account filter is sent to the API", () => {
  assert.doesNotMatch(render(inv(), "eu-west-1"), /DEMO_kb/);
  assert.equal(aiAssetsPath(""), "/api/aws/ai-assets");
  assert.equal(aiAssetsPath("c1"), "/api/aws/ai-assets?account=c1");
  assert.equal(kindLabel("sagemaker_model_package_group"), "SageMaker model package group");
});
