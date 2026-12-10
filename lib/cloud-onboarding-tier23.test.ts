import assert from "node:assert/strict";
import test from "node:test";
import { visibleConnectProviders } from "./api/cloud-onboarding";
import { toCloudAccount } from "./api/adapters/control";
import { checkCreateBody } from "./api/scans";

test("Tier 2 & Tier 3 tabs stay hidden unless explicitly enabled", () => {
  assert.deepEqual(visibleConnectProviders(false, false), ["aws", "azure", "gcp"]);
  assert.deepEqual(visibleConnectProviders(true, false), [
    "aws", "azure", "gcp", "kubernetes", "oraclecloud", "alibabacloud", "openstack",
  ]);
  assert.equal(visibleConnectProviders(true, true).length, 13);
});

test("scan request validator and account adapter recognise all 13 providers", () => {
  const id = "11111111-1111-1111-1111-111111111111";
  for (const p of [
    "aws", "azure", "gcp", "kubernetes", "oraclecloud", "alibabacloud",
    "openstack", "github", "m365", "cloudflare", "okta", "vercel", "googleworkspace",
  ]) {
    const chk = checkCreateBody(JSON.stringify({ cloud_account_id: id, engine: "prowler", provider: p }));
    assert.equal(chk.ok, true, `provider ${p} rejected`);
    const acct = toCloudAccount({ id, alias: "acct", provider: p, accountIdMasked: "acct-1", connection: "CONNECTED" });
    assert.equal(acct.provider, p.toUpperCase());
  }
  const bad = checkCreateBody(JSON.stringify({ cloud_account_id: id, engine: "prowler", provider: "evil_cloud" }));
  assert.equal(bad.ok, false);
});

test("AWS is offered in the Connect form only when the environment enables it (the API gate stays authoritative)", async () => {
  const { awsConnectEnabled } = await import("./api/cloud-onboarding");
  assert.equal(awsConnectEnabled(false), false);
  assert.equal(awsConnectEnabled(true), true);
  assert.equal(awsConnectEnabled(), process.env.NEXT_PUBLIC_ENABLE_AWS_PROVIDER === "true");
});
