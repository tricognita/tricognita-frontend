import { test } from "node:test";
import assert from "node:assert/strict";
import { accountNote, assetsPath, emptyText, parseAssetsPage, type AssetAccount } from "./assets";

const row = {
  id: "r1", connection_id: "c1", cloud_account_id: "••••9012", provider: "aws", region: "us-east-1", resource_type: "AwsS3Bucket",
  resource_id: "example-bucket", resource_name: "example-bucket", tags: {}, metadata: {}, state: "present", not_found_at: null,
  last_seen_at: "2026-01-02T00:00:00Z",
};
const account = { id: "c1", provider: "aws", ref: "••••9012", last_complete_scan_at: null, last_complete_scan_had_gaps: null };
const page = (over: object = {}) => ({ resources: [row], count: 1, total: 1, next_cursor: null, accounts: [account], ...over });

test("a page is read from the wire", () => {
  assert.deepEqual(parseAssetsPage(page({ next_cursor: "abc", total: 7 })), {
    assets: [{ id: "r1", accountId: "c1", accountRef: "••••9012", provider: "aws", region: "us-east-1", type: "AwsS3Bucket",
      name: "example-bucket", state: "present", notFoundAt: null, lastSeenAt: "2026-01-02T00:00:00Z" }],
    total: 7,
    next: "abc",
    accounts: [{ id: "c1", provider: "aws", ref: "••••9012", completeAt: null, hadGaps: false }],
  });
  assert.equal(parseAssetsPage(page({ resources: [{ ...row, resource_name: "" , resource_id: "i-0123" }] })).assets[0].name, "i-0123");
  assert.deepEqual(parseAssetsPage(page({ resources: [], total: 0 })).assets, []);
});

test("an unreadable answer or an unknown state is an error, never an empty list or a present asset", () => {
  for (const bad of [null, {}, page({ resources: null }), page({ total: "1" }), page({ accounts: null }),
    page({ resources: [{ ...row, state: "gone" }] }), page({ resources: [{ ...row, id: undefined }] }),
    page({ accounts: [{ ...account, last_complete_scan_at: "2026-01-02T00:00:00Z" }] })]) {
    assert.throws(() => parseAssetsPage(bad));
  }
});

test("only filters that are set are sent, encoded", () => {
  assert.equal(assetsPath({}, null), "/api/cloud/resources?limit=50");
  assert.equal(assetsPath({ state: "not_found", account: "c1", q: "a&b" }, "abc"),
    "/api/cloud/resources?limit=50&state=not_found&account=c1&q=a%26b&cursor=abc");
});

const acc = (over: Partial<AssetAccount>): AssetAccount => ({ id: "c1", provider: "aws", ref: "x", completeAt: "2026-01-02T00:00:00Z", hadGaps: false, ...over });

test("an account says when its list may be incomplete", () => {
  assert.equal(accountNote(acc({})), null);
  assert.match(accountNote(acc({ completeAt: null })) ?? "", /not been completely scanned/i);
  assert.match(accountNote(acc({ hadGaps: true })) ?? "", /could not read everything/i);
});

test("an empty list is never presented as an empty account unless a complete scan says so", () => {
  assert.match(emptyText([], false).title, /no connected accounts/i);
  assert.match(emptyText([acc({ completeAt: null })], false).description, /does not mean/i);
  assert.match(emptyText([acc({ hadGaps: true })], false).description, /does not mean/i);
  assert.match(emptyText([acc({})], false).description, /found none/i);
  assert.match(emptyText([acc({ completeAt: null })], true).title, /match these filters/i);
});
