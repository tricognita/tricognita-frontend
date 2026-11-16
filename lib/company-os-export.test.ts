// Company OS lead-pull v1: the product side must reproduce the contract's test vectors and its paging rules.
// The two secrets below are the TEST values printed in INTEGRATION_CONTRACT.md section 7 on purpose; they are
// never configured in any deployed environment.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildEnvelope, cursorOf, pageLeads, parseLimit, signEnvelope, signPull, validCursor, verifyPull,
} from "./company-os-export";
import type { LeadEntry } from "./leads";

const INTAKE = "TEST-ONLY-intake-secret-0123456789abcdef-not-for-any-real-system";
const PULL = "TEST-ONLY-pull-secret-0123456789abcdef-not-for-any-real-system!!";
const T = 1794873600;
const ENVELOPE =
  '{"schema":"tricognita.lead.v1","lead_id":"lead_test_0001","request_id":"req_test_0001","received_at":"2026-11-16T07:00:00Z","kind":"scoping_call","name":"Test Person","email":"test.person@example.invalid","company":"Example Synthetic Co","message":"Synthetic enquiry for contract testing.","source_page":"/contact"}';
const CURSOR = "2026-11-16T07:00:00Z|lead_test_0001";

test("contract vector: envelope signature", () => {
  assert.equal(signEnvelope(INTAKE, ENVELOPE, T), "t=1794873600,v1=5a3d71ef2eb76dcf29e425c353576a4aa8de84cf17d9b5bfff2c5eb5d9d66a38");
});

test("contract vectors: pull authentication, first pull and with a cursor", () => {
  assert.equal(signPull(PULL, "", "50", T), "t=1794873600,v1=991bdb8ba1251b3e9920a4079c7753f2221c421f7c58fff7101ad36e711b4841");
  assert.equal(signPull(PULL, CURSOR, "50", T), "t=1794873600,v1=f6938d9bdb46f02500c32a17685020ac5f0a9b7f4d944d83b1ceacc3c558a0ff");
});

test("verifyPull accepts the vectors and the previous secret, and refuses everything else", () => {
  const h1 = signPull(PULL, "", "50", T);
  assert.equal(verifyPull(h1, "", "50", [PULL, undefined], T), true);
  assert.equal(verifyPull(h1, "", "50", [undefined, PULL], T), true, "previous secret");
  assert.equal(verifyPull(h1, "", "50", ["x".repeat(40), PULL], T), true, "current differs, previous matches");
  assert.equal(verifyPull(h1, "", "50", ["x".repeat(40)], T), false, "wrong secret");
  assert.equal(verifyPull(h1, "", "50", [undefined, undefined], T), false, "no secret configured");
  assert.equal(verifyPull(h1, "", "50", ["short"], T), false, "secret under 32 bytes is not usable");
  assert.equal(verifyPull(h1, CURSOR, "50", [PULL], T), false, "after is signed");
  assert.equal(verifyPull(h1, "", "10", [PULL], T), false, "limit is signed");
  assert.equal(verifyPull(null, "", "50", [PULL], T), false);
  assert.equal(verifyPull("garbage", "", "50", [PULL], T), false);
  assert.equal(verifyPull(h1.toUpperCase(), "", "50", [PULL], T), false);
  assert.equal(verifyPull(h1, "", "50", [PULL], T + 300), true, "edge of the window");
  assert.equal(verifyPull(h1, "", "50", [PULL], T + 301), false, "stale");
  assert.equal(verifyPull(h1, "", "50", [PULL], T - 301), false, "from the future");
});

const lead = (over: Partial<LeadEntry> = {}): LeadEntry => ({
  id: "ld_abc_def1234", kind: "scoping_call", name: "Test Person", email: "test.person@example.invalid",
  company: "Example Synthetic Co", use_case: "Synthetic enquiry for contract testing.",
  source_path: "https://staging.tricognita.com/contact?utm=x", user_agent: "UA-SECRET", status: "contacted",
  notes: "internal founder note", contacted_by: "founder@example.invalid", submitted_at: "2026-11-16T07:00:00.000Z", ...over,
});

test("envelope carries only the contract's fields", () => {
  const env = JSON.parse(buildEnvelope(lead()));
  assert.deepEqual(Object.keys(env), ["schema", "lead_id", "request_id", "received_at", "kind", "name", "email", "company", "message", "source_page"]);
  assert.equal(env.source_page, "/contact", "path only, no host or query");
  const text = buildEnvelope(lead());
  for (const secret of ["UA-SECRET", "internal founder note", "founder@example.invalid", "contacted"]) assert.ok(!text.includes(secret));
});

test("kind mapping follows the contract", () => {
  const k = (kind: LeadEntry["kind"]) => JSON.parse(buildEnvelope(lead({ kind }))).kind;
  assert.deepEqual(["scoping_call", "request_demo", "pilot_application", "contact", "waitlist"].map((x) => k(x as LeadEntry["kind"])),
    ["scoping_call", "demo", "pilot", "contact", "other"]);
});

test("single-line fields lose control characters; message keeps line breaks; optional fields are omitted", () => {
  const env = JSON.parse(buildEnvelope(lead({ name: "A\r\nB", company: undefined, use_case: "l1\nl2\u0007", source_path: undefined })));
  assert.equal(env.name, "A  B");
  assert.equal(env.message, "l1\nl2 ");
  assert.ok(!("company" in env) && !("source_page" in env));
});

test("envelope is stable: the same enquiry always produces the same bytes", () => {
  assert.equal(buildEnvelope(lead()), buildEnvelope(lead()));
});

test("cursor syntax and limit parsing", () => {
  assert.ok(validCursor("") && validCursor(CURSOR) && validCursor(cursorOf(lead())));
  for (const bad of ["x", "2026-11-16|lead", `${CURSOR}\n`, `${CURSOR}|x`, "a".repeat(300)]) assert.equal(validCursor(bad), false, bad);
  assert.equal(parseLimit(null), 50);
  assert.equal(parseLimit("1"), 1);
  assert.equal(parseLimit("50"), 50);
  for (const bad of ["0", "51", "-1", "1.5", "abc", "1e1", "0050x"]) assert.equal(parseLimit(bad), null, bad);
});

const mk = (n: number) => lead({ id: `ld_${String(n).padStart(8, "0")}`, submitted_at: `2026-11-16T07:00:${String(n).padStart(2, "0")}.000Z` });

test("paging: oldest first, strictly after the cursor, no gap and no duplicate across pages", () => {
  const all = [5, 1, 4, 2, 3, 6].map(mk); // stored newest-first or any order: the export sorts
  const seen: string[] = [];
  let after = "";
  for (let i = 0; i < 10; i++) {
    const p = pageLeads(all, after, 2);
    seen.push(...p.leads.map((l) => l.id));
    after = p.nextCursor;
    if (!p.more) break;
  }
  assert.deepEqual(seen, [1, 2, 3, 4, 5, 6].map((n) => mk(n).id));
  const done = pageLeads(all, after, 2);
  assert.deepEqual(done.leads, []);
  assert.equal(done.nextCursor, after, "no new leads: the received cursor comes back");
  assert.equal(done.more, false);
  assert.equal(done.truncated, false);
});

test("a retry with the same cursor returns the same leads", () => {
  const all = [1, 2, 3, 4].map(mk);
  const first = pageLeads(all, cursorOf(mk(1)), 2);
  assert.deepEqual(pageLeads(all, cursorOf(mk(1)), 2), first);
  assert.deepEqual(first.leads.map((l) => l.id), [mk(2).id, mk(3).id]);
  assert.equal(first.more, true);
});

test("same timestamp: ties are ordered by id, so none is skipped", () => {
  const same = ["ld_aaaaaaaa", "ld_bbbbbbbb", "ld_cccccccc"].map((id) => lead({ id, submitted_at: "2026-11-16T07:00:00.000Z" }));
  const p1 = pageLeads(same, "", 1);
  const p2 = pageLeads(same, p1.nextCursor, 1);
  const p3 = pageLeads(same, p2.nextCursor, 1);
  assert.deepEqual([p1, p2, p3].map((p) => p.leads[0].id), ["ld_aaaaaaaa", "ld_bbbbbbbb", "ld_cccccccc"]);
});

test("truncated: the cursor is older than everything the inbox still holds", () => {
  const all = [3, 4, 5].map(mk);
  const p = pageLeads(all, cursorOf(mk(1)), 50);
  assert.equal(p.truncated, true);
  assert.equal(p.leads.length, 3, "what remains is still exported");
  assert.equal(pageLeads(all, cursorOf(mk(3)), 50).truncated, false, "the oldest held lead is not a loss");
  assert.equal(pageLeads(all, "", 50).truncated, false);
  assert.equal(pageLeads([], cursorOf(mk(1)), 50).truncated, false);
});
