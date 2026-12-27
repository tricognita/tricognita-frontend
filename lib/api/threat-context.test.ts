import { test } from "node:test";
import assert from "node:assert/strict";
import { threatContextReasonText, validateThreatContext, type ThreatContext } from "./threat-context";

const ID = "11111111-1111-4111-8111-111111111111";
const CONN = "22222222-2222-4222-8222-222222222222";

const validContext = (): ThreatContext => ({
  assets: [
    {
      asset: "arn:aws:s3:::example-bucket",
      resource_id: ID,
      resource_type: "AwsS3Bucket",
      findings: {
        state: "known",
        total: 1,
        items: [{ id: ID, title: "Bucket allows public reads", severity: "high" }],
      },
      exposure: {
        state: "known",
        reachable: true,
        edge_state: "confirmed",
        path_hops: 1,
        entry_kind: "internet",
        path_node_kinds: ["internet", "bucket"],
      },
    },
  ],
  principal: {
    principal: "arn:aws:iam::••••9012:role/example-role",
    state: "known",
    identity: {
      id: "hash1",
      name: "example-role",
      kind: "role",
      connection_id: CONN,
      admin: "yes",
      score: 85,
      reasons: [{ code: "admin", text: "Has full control of the account.", points: 50 }],
      complete: false,
      unread: ["identity_policies"],
    },
  },
});

test("validateThreatContext accepts complete payloads and rejects malformed shapes", () => {
  assert.equal(validateThreatContext(validContext()), null);
  assert.notEqual(validateThreatContext(null), null);
  assert.notEqual(validateThreatContext({ ...validContext(), assets: "nope" }), null);
  assert.notEqual(
    validateThreatContext({
      ...validContext(),
      assets: [{ ...validContext().assets[0], findings: { state: "safe", total: 0, items: [] } }],
    }),
    null,
  );
  assert.notEqual(
    validateThreatContext({
      ...validContext(),
      principal: { principal: "root", state: "not_known", reason: "principal_not_in_graph", identity: { bad: true } },
    }),
    null,
  );
});

test("threatContextReasonText explains fixed codes and never hides unknown text", () => {
  assert.match(threatContextReasonText("asset_not_in_inventory"), /not in the current inventory/);
  assert.match(threatContextReasonText("graph_older_than_last_scan"), /older than the latest completed scan/);
  assert.match(threatContextReasonText("graph_truncated"), /cut short/);
  assert.match(threatContextReasonText("principal_not_set"), /No identity was recorded/);
  assert.equal(threatContextReasonText("custom_reason_code"), "custom_reason_code");
  assert.equal(threatContextReasonText(""), "No reason was recorded.");
});
