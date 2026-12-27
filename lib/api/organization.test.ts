import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OrganizationView } from "@/lib/product/OrganizationView";
import { organizationNote, parseOrganization, parseResults, resultText, type Organization } from "./organization";

const account = { id: "123456789012", name: "DEMO_member", status: "ACTIVE", connectable: true, credential_id: null, connection_status: null };
const wire = (over: object = {}) => ({
  state: "ASSESSED", reason: null, observed_at: "2026-01-02T00:00:00Z", simulated: false, accounts: [account], ...over,
});
const render = (organization: Organization, over: object = {}) =>
  renderToStaticMarkup(React.createElement(OrganizationView, {
    organization, selected: [], busy: false, results: null, error: null, onToggle: () => {}, onConnect: () => {}, ...over,
  }));

test("an unread or unknown answer is an error, never an empty list", () => {
  for (const bad of [null, {}, wire({ state: "OTHER" }), wire({ accounts: null }), wire({ accounts: [{ ...account, id: 1 }] })]) {
    assert.throws(() => parseOrganization(bad));
  }
  assert.equal(parseOrganization(wire({ state: "NOT_ASSESSED", accounts: null })).accounts, null);
  assert.throws(() => parseResults({}));
});

test("not assessed gives its reason in words and offers no action", () => {
  for (const [reason, words] of [["not_scanned", /not been scanned/], ["access_denied", /refused/], ["throttled", /limited/],
    ["read_failed", /did not return/], ["too_many_accounts", /more accounts/], ["connection_changed", /another AWS account/]] as const) {
    const o = parseOrganization(wire({ state: "NOT_ASSESSED", reason, accounts: null }));
    assert.match(organizationNote(o)!.description, words);
    const html = render(o);
    assert.match(html, /Organization not assessed/);
    assert.match(html, /unknown/);
    assert.doesNotMatch(html, /Connect and scan|no member accounts/);
  }
});

test("not being in an organization is said plainly", () => {
  const html = render(parseOrganization(wire({ state: "NOT_IN_ORGANIZATION", accounts: null })));
  assert.match(html, /Not part of an AWS organization/);
  assert.doesNotMatch(html, /Connect and scan/);
});

test("the list shows status and connection, says the role must exist, and only connectable accounts can be chosen", () => {
  const o = parseOrganization(wire({ accounts: [account, { ...account, id: "000000000000", name: "DEMO_old", status: "SUSPENDED", connectable: false }] }));
  const html = render(o);
  assert.match(html, /role must already exist in each member account/);
  assert.match(html, /suspended/);
  assert.match(html, /cannot be connected/);
  const boxes = html.match(/<input[^>]*>/g)!;
  assert.doesNotMatch(boxes[0], /disabled/);
  assert.match(boxes[1], /disabled/);
});

test("no more than 20 accounts can be chosen", () => {
  const many = Array.from({ length: 21 }, (_, i) => ({ ...account, id: String(i).padStart(12, "0") }));
  const html = render(parseOrganization(wire({ accounts: many })), { selected: many.slice(0, 20).map((a) => a.id) });
  assert.match(html.match(/<input[^>]*>/g)![20], /disabled/);
});

test("each account's result is shown", () => {
  const results = parseResults({ results: [
    { account_id: account.id, connection: "connected", verification: "pending", scan: "queued" },
    { account_id: "000000000000", connection: "failed", scan: "not_queued", reason: "label_in_use" },
  ] });
  assert.equal(resultText(results[0]), "Connected, the scan will verify the role, scan queued.");
  assert.match(resultText(results[1]), /Not connected, no scan queued\. Reason: another connection/);
  const html = render(parseOrganization(wire()), { results });
  assert.match(html, /DEMO_member/);
  assert.match(html, /scan queued/);
});
