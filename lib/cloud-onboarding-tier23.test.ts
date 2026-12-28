import assert from "node:assert/strict";
import test from "node:test";
import { visibleConnectProviders } from "./api/cloud-onboarding";
import { toCloudAccount } from "./api/adapters/control";
import { checkCreateBody } from "./api/scans";

test("Tier 2 & Tier 3 tabs stay hidden unless explicitly enabled", () => {
  assert.deepEqual(visibleConnectProviders(false, false, false), ["aws", "azure"]);
  assert.deepEqual(visibleConnectProviders(true, false, false), [
    "aws", "azure", "gcp", "kubernetes", "oraclecloud", "alibabacloud", "openstack",
  ]);
  assert.equal(visibleConnectProviders(true, true, false).length, 13);
});

test("GCP is outside the pilot scope: offered only with its own flag or the tier-2 flag", () => {
  assert.deepEqual(visibleConnectProviders(false, false, true), ["aws", "azure", "gcp"]);
  assert.ok(!visibleConnectProviders(false, true, false).includes("gcp"));
  assert.ok(visibleConnectProviders(true, false).includes("gcp"));
  assert.ok(!visibleConnectProviders().includes("gcp") || process.env.NEXT_PUBLIC_ENABLE_GCP === "true");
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

test("defaultConnectProvider prioritizes AWS when supported/enabled and falls back when AWS is disabled", async () => {
  const { defaultConnectProvider, buildAwsRegionsPayload, servicePlaceholderForProvider, resolveScanCapabilityState } =
    await import("./api/cloud-onboarding");

  assert.equal(defaultConnectProvider(["aws", "azure"], true), "aws");
  assert.equal(defaultConnectProvider(["azure", "aws"], true), "aws");
  assert.equal(defaultConnectProvider(["aws", "azure"], false), "azure");

  assert.deepEqual(buildAwsRegionsPayload("all", ["ap-south-1"], "us-east-1"), []);
  assert.deepEqual(
    buildAwsRegionsPayload("selected", ["ap-south-1", "me-central-1"], "eu-west-1, AP-SOUTH-1"),
    ["ap-south-1", "me-central-1", "eu-west-1"],
  );

  assert.equal(servicePlaceholderForProvider(undefined), "All supported services for the selected account");
  assert.match(servicePlaceholderForProvider("azure"), /entra, storage, keyvault/);
  assert.match(servicePlaceholderForProvider("aws"), /iam, s3, ec2/);

  assert.equal(resolveScanCapabilityState({ providerStatus: "available" }), "Supported");
  assert.equal(resolveScanCapabilityState({ providerStatus: "beta" }), "Partially supported");
  assert.equal(resolveScanCapabilityState({ providerStatus: "available", accountConnection: "PERMISSION_FAILURE" }), "Permission required");
  assert.equal(resolveScanCapabilityState({ providerStatus: "available", accountConnection: "PERMISSION_PARTIAL" }), "Permission required");
  assert.equal(resolveScanCapabilityState({ providerSupportedByEngine: false }), "Unsupported");
  assert.equal(resolveScanCapabilityState({ enginesUnavailable: true }), "Temporarily unavailable");
  assert.equal(resolveScanCapabilityState({ providerStatus: "not_validated" }), "Not assessed");
});
