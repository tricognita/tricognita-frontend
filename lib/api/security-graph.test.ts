import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AttackPathsView } from "@/lib/product/AttackPathsView";
import { IdentityDetailView, IdentityRanking } from "@/lib/product/IdentityAccessView";
import { GraphNodeView, SecurityGraphView } from "@/lib/product/SecurityGraphView";
import { edgeText, gapLines, graphPath, identityPath, nodePath, parseAttackPaths, parseIdentities, parseIdentityDetail, parseNeighbourhood, parseSecurityGraph } from "./security-graph";

const acct = { connection_id: "c1", ref: "•••• 9012", not_assessed_reason: null, scan_id: "s", observed_at: "2026-01-02T00:00:00Z", simulated: false, organization_policies: "none", nodes: 3, edges: 2, gaps: [] };
const gap = { ...acct, gaps: [{ area: "secrets", region: "us-east-1", state: "NOT_ASSESSED", reason: "access_denied" }, { area: "secrets", region: "eu-west-1", state: "NOT_ASSESSED", reason: "access_denied" }] };
const unscanned = { ...acct, not_assessed_reason: "not_scanned", observed_at: undefined, organization_policies: undefined };
const node = (id: string, kind: string, over: object = {}) => ({ id, kind, name: `DEMO_${id}`, region: "", connection_ids: ["c1"], attrs: {}, ...over });
const edge = (from: string, kind: string, to: string, state = "confirmed") => ({ from, to, kind, state, source: "iam:GetAccountAuthorizationDetails", evidence: ["policy DEMO, statement 1"], scan_id: "s", connection_id: "c1" });
const nodes = [node("net", "internet"), node("web", "instance"), node("data", "bucket", { sensitivity: "unknown" })];
const steps = [edge("net", "reaches", "web"), edge("web", "can_read", "data", "unknown")];
const path = { id: "p", score: 45, state: "possible", reasons: [{ code: "from_internet", text: "Anyone on the internet can start here", points: 40 }, { code: "not_confirmed", text: "At least one step could not be confirmed", points: -20 }], entry: "net", target: "data", steps };
const paths = (over: object = {}) => ({ accounts: [acct], nodes, paths: [path], total: 1, max_steps: 8, choke_points: [{ edge: steps[0], closes_paths: 1 }], entries: 1, truncated: false, ...over });
const who = { id: "ana", name: "DEMO_ana", kind: "user", connection_id: "c1", admin: "no", score: 35, reasons: [{ code: "escalation", text: "It can give itself full control of the account in one step", points: 35 }], complete: true, unread: [], last_activity: "", activity_known: false };
const detail = (over: object = {}) => ({
  account: acct, identity: who, attrs: {}, last_used_known: true, service_linked: false,
  services: [{ service: "s3", allowed: 2, unknown: 1, total: 100, all_resources: false, policies: ["DEMO"], tracked: true, last_used: "" }],
  suggestions: [{ kind: "unused_services", services: ["s3"], policy: { Statement: [{ Effect: "Deny" }] } }], ...over,
});
const html = (el: React.ReactElement) => renderToStaticMarkup(el);

test("an unreadable answer is an error, never an empty page", () => {
  for (const bad of [null, {}, [], { accounts: [] }]) {
    for (const parse of [parseSecurityGraph, parseNeighbourhood, parseAttackPaths, parseIdentities, parseIdentityDetail]) assert.throws(() => parse(bad));
  }
  assert.throws(() => parseAttackPaths(paths({ nodes: nodes.slice(1) })), "a step to a missing node");
  assert.throws(() => parseAttackPaths(paths({ paths: [{ ...path, steps: [] }] })));
  assert.throws(() => parseAttackPaths(paths({ paths: [{ ...path, state: "safe" }] })));
  assert.throws(() => parseIdentityDetail(detail({ identity: { ...who, admin: "maybe" } })));
});

test("a path shows its steps, evidence, source, score and reasons", () => {
  const out = html(React.createElement(AttackPathsView, { data: parseAttackPaths(paths()) }));
  for (const s of ["DEMO_net to DEMO_data", "Score 45 of 100", "Not confirmed", "can connect to", "may be able to read", "policy DEMO, statement 1", "Source: iam:GetAccountAuthorizationDetails", "+40", "-20", "Closes 1 of 1 path"]) {
    assert.ok(out.includes(s), s);
  }
});

test("no paths is an all-clear only when everything was read", () => {
  const none = (accounts: object[]) => html(React.createElement(AttackPathsView, { data: parseAttackPaths(paths({ accounts, nodes: [], paths: [], total: 0, choke_points: [] })) }));
  assert.match(none([]), /No connected AWS accounts/);
  assert.match(none([unscanned]), /Not assessed yet/);
  assert.match(none([gap]), /does not mean there are none/);
  assert.match(none([gap]), /Secrets: AWS refused the read \(us-east-1, eu-west-1\)/);
  assert.match(none([acct]), /No attack paths found/);
  assert.doesNotMatch(none([acct]), /does not mean/);
});

test("gaps name the area, and organization policies are said when they were not evaluated", () => {
  assert.deepEqual(gapLines(parseSecurityGraph({ accounts: [{ ...acct, organization_policies: "not_evaluated" }], counts: {}, nodes: [], truncated: false }).accounts[0]).length, 1);
  assert.equal(edgeText({ kind: "administers", state: "unknown" }), "possibly has");
});

test("the graph lists what was read, and unclassified data is unknown, not low", () => {
  const data = parseSecurityGraph({ accounts: [acct], counts: { bucket: 1 }, nodes, truncated: true });
  const out = html(React.createElement(SecurityGraphView, { data, filtered: false }));
  for (const s of ["DEMO_data", "S3 bucket", "Sensitivity unknown", "Only the first 3", "node=data"]) assert.ok(out.includes(s), s);
  assert.match(html(React.createElement(SecurityGraphView, { data: { ...data, nodes: [] }, filtered: true })), /Nothing matches/);
});

test("one node shows what leads to it and what it leads to", () => {
  const out = html(React.createElement(GraphNodeView, { data: parseNeighbourhood({ accounts: [gap], node: nodes[1], nodes, edges: steps, depth: 1, truncated: false }) }));
  for (const s of ["Leads here", "Leads to", "DEMO_net", "DEMO_data", "Not confirmed", "Secrets"]) assert.ok(out.includes(s), s);
});

test("identities are ranked, and an incomplete one says so", () => {
  const list = (i: object, accounts: object[] = [acct]) => html(React.createElement(IdentityRanking, { data: parseIdentities({ accounts, identities: [i], total: 1, incomplete: 1, truncated: false }) }));
  assert.match(list(who), /give itself full control/);
  assert.match(list({ ...who, complete: false }), /At least 35/);
  assert.match(list({ ...who, score: 0, reasons: [], complete: false }), /real risk may be higher/);
});

test("the detail explains access and suggestions without claiming more than was read", () => {
  const show = (over: object = {}) => html(React.createElement(IdentityDetailView, { data: parseIdentityDetail(detail(over)) }));
  const out = show();
  for (const s of ["2 of 100 allowed, 1 could not be decided", "No use on record", "Remove unused services", "Nothing here is applied", "second person"]) assert.ok(out.includes(s), s);
  const unread = show({ last_used_known: false, suggestions: [] });
  assert.match(unread, /unused access cannot be pointed out/);
  assert.match(unread, /Not known/);
  assert.doesNotMatch(unread, /No suggestions|No use on record/);
  assert.match(show({ service_linked: true, suggestions: [] }), /AWS manages this role/);
  assert.match(show({ services: [], identity: { ...who, complete: false, unread: ["policy DEMO"] } }), /its policies were not all read/);
});

test("filters are encoded into the request", () => {
  assert.equal(graphPath("", ""), "/api/aws/security-graph");
  assert.equal(graphPath("a&b", "role"), "/api/aws/security-graph?q=a%26b&kind=role");
  assert.equal(nodePath("n", 2), "/api/aws/security-graph?node=n&depth=2");
  assert.equal(identityPath("x&y"), "/api/aws/identities?id=x%26y");
});
