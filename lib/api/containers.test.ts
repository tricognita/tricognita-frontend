import assert from "node:assert/strict";
import { test } from "node:test";
import { accountText, allRead, containersPath, gapText, unscannedText, validateContainers, vulnCountText, type ContainerAccount } from "./containers";

const account = (over: Partial<ContainerAccount> = {}): ContainerAccount => ({ id: "a", ref: "", reason: "", observed_at: null, read: 1, gaps: [], ...over });
const image = {
  id: "i", image: "nginx:1", registry: "docker.io", digest: "", running: 1, clusters: ["one"], services: [], last_seen_at: "2026-12-01T00:00:00Z",
  vulnerabilities: { assessed: false, reason: "digest_unknown", counts: {}, scanned_at: null }, posture: { assessed: false, total: 0, items: [] },
};

test("an image that was not scanned is not assessed, and never shown as zero", () => {
  assert.equal(vulnCountText({ assessed: false, counts: { critical: 0 }, scanned_at: null }), "Not assessed");
  assert.equal(vulnCountText({ assessed: true, counts: { critical: 0 }, scanned_at: "x" }), "None found");
  assert.equal(vulnCountText({ assessed: true, counts: { critical: 1, low: 2 }, scanned_at: "x" }), "1 critical, 2 low");
  assert.equal(vulnCountText({ assessed: false, counts: { high: 1 }, scanned_at: null }), "1 high (from an earlier scan)");
  assert.match(unscannedText("other_registry"), /not in Amazon ECR/);
});

test("what was not read is named", () => {
  assert.equal(gapText({ platform: "ecs", region: "us-east-1", cluster: "one", reason: "access_denied" }), "ECS cluster one in us-east-1: the scan role may not read it.");
  assert.match(gapText({ platform: "eks", region: "us-east-1", cluster: "k", reason: "cluster_access_needed" }), /^EKS cluster k/);
  assert.equal(accountText(account()), null);
  assert.ok(accountText(account({ reason: "not_scanned" })));
  assert.equal(allRead([account()]), true);
  assert.equal(allRead([account(), account({ reason: "access_denied" })]), false);
  assert.equal(allRead([account({ gaps: [{ platform: "eks", region: "r", cluster: "c", reason: "x" }] })]), false);
});

test("a page without its accounts or with a malformed image is refused", () => {
  const page = { images: [image], accounts: [account()], next: null };
  assert.equal(validateContainers(page), null);
  assert.ok(validateContainers({ ...page, accounts: undefined }));
  assert.ok(validateContainers({ ...page, images: [{ ...image, vulnerabilities: undefined }] }));
  assert.ok(validateContainers([]));
  assert.equal(containersPath("", "a b", 50), "/api/cloud/containers?q=a+b&limit=50&offset=50");
});
