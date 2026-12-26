import { test } from "node:test";
import assert from "node:assert/strict";
import { isDeniedError } from "./client";
import { parsePlan, limitText } from "./plan";

const live = { plan: "starter", status: "active", enforced: true, unlimited: false, usage: { team_members: { used: 4, limit: 10 }, cloud_accounts: { used: 2, limit: -1 }, scans_this_month: 9 } };

test("the plan is what the API knows, and no limit is not a number", () => {
  const p = parsePlan({ live, plan: { id: "free" } });
  assert.equal(p.plan, "starter");
  assert.deepEqual(p.members, { used: 4, limit: 10 });
  assert.equal(p.accounts.limit, null);
});

test("without an answer from the API there is an error, never a default plan or a zero", () => {
  for (const b of [null, {}, { plan: { id: "free" }, live: null }, { live: { ...live, plan: "" } }, { live: { ...live, enforced: undefined } }, { live: { ...live, usage: undefined } },
    { live: { ...live, usage: { ...live.usage, scans_this_month: null } } }, { live: { ...live, usage: { ...live.usage, team_members: { used: 1 } } } }]) assert.throws(() => parsePlan(b));
});

test("a refusal is told apart from an outage", () => {
  assert.throws(() => parsePlan({ live: null, live_refused: true }), (e) => isDeniedError(e));
  assert.throws(() => parsePlan({ live: null, live_refused: false }), (e) => !isDeniedError(e));
});

test("a limit says whether it is applied", () => {
  assert.match(limitText({ used: 1, limit: 3 }, false), /not applied/);
  assert.match(limitText({ used: 3, limit: 3 }, true), /no more/);
  assert.equal(limitText({ used: 1, limit: 3 }, true), "The limit is 3.");
  assert.equal(limitText({ used: 1, limit: null }, true), "No limit.");
});
