import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import type { Role } from "../auth";
import {
  governanceProblem,
  planKillSwitchList,
  planKillSwitchSet,
  planPolicyCreate,
  planPolicyList,
  shapeKillSwitches,
  shapePolicies,
  validateKillSwitches,
  validatePolicies,
} from "./remediation-governance";

const ROLES = ["ADMIN", "SECOPS", "AUDITOR", "VIEWER", "CLIENT", "SOC_LEAD", "DEVSECOPS", "CLOUD_ENGINEER", "RED_TEAMER",
  "FINOPS_ANALYST", "DESIGNER"] as Role[];
const READERS = ["ADMIN", "SECOPS", "SOC_LEAD", "DEVSECOPS", "CLOUD_ENGINEER", "RED_TEAMER", "FINOPS_ANALYST"];
const NOW = new Date("2026-12-23T12:00:00Z");
const ACCOUNT = "123456789012";

const policy = { policyId: "tenant", level: "tenant", mode: "APPROVAL_BASED", approvals: 2 };
const create = (extra: object, role: string = "ADMIN") => planPolicyCreate(role, JSON.stringify({ ...policy, ...extra }), NOW);
const set = (body: object, role: string = "ADMIN") => planKillSwitchSet(role, JSON.stringify(body));
const forwarded = (p: ReturnType<typeof planPolicyCreate>) => {
  assert.ok(p.ok, JSON.stringify(p));
  return JSON.parse(p.body ?? "null");
};

test("every role, for each plan function; refusal is 403 before anything else", () => {
  for (const role of [...ROLES, null, undefined, "NOBODY"]) {
    const name = String(role);
    const plans: Array<[ReturnType<typeof planPolicyList>, boolean]> = [
      [planPolicyList(role), READERS.includes(name)],
      [planKillSwitchList(role), READERS.includes(name)],
      [planPolicyCreate(role, JSON.stringify(policy), NOW), role === "ADMIN"],
      [planKillSwitchSet(role, JSON.stringify({ engaged: true, reason: "r" })), role === "ADMIN" || role === "SECOPS"],
      // a bad body from a role that may not write is still a 403, not a 400
      [planPolicyCreate(role, "nonsense", NOW), false],
    ];
    plans.slice(0, 4).forEach(([p, may], i) => {
      assert.equal(p.ok, may, `${name} #${i}`);
      if (!p.ok) assert.equal(p.status, 403, `${name} #${i}`);
    });
    if (role !== "ADMIN") {
      const bad = plans[4][0];
      assert.equal(!bad.ok && bad.status, 403, name);
    }
  }
});

test("only known body fields are forwarded; a tenant in the body is dropped", () => {
  const full = {
    policyId: "account-1", level: "account", accountId: ACCOUNT, mode: "MANUAL", approvals: 0, approvalTtlMinutes: 60,
    windows: [{ tz: "Europe/London", days: [1, 2], start: 60, end: 120 }], expiresAt: "2027-01-01T00:00:00Z", disabled: true,
  };
  const extra = { tenantId: "other", tenant_id: "other", version: 99, createdBy: "someone", createdAt: "x" };
  assert.deepEqual(forwarded(planPolicyCreate("ADMIN", JSON.stringify({ ...full, ...extra }), NOW)), full);
  const nested = forwarded(create({ windows: [{ tz: "UTC", days: [0], start: 0, end: 60, tenantId: "x" }] }));
  assert.deepEqual(nested.windows, [{ tz: "UTC", days: [0], start: 0, end: 60 }]);
  const k = set({ accountId: ACCOUNT, engaged: true, reason: " stop ", tenantId: "other", actor: "x" });
  assert.deepEqual(k.ok && JSON.parse(k.body ?? "null"), { accountId: ACCOUNT, engaged: true, reason: "stop" });
});

test("invalid policy bodies are refused with 400 before upstream", () => {
  for (const body of ["", "nonsense", "null", "[]", "1"]) {
    const p = planPolicyCreate("ADMIN", body, NOW);
    assert.equal(!p.ok && p.status, 400, body);
  }
  const window = { tz: "UTC", days: [1], start: 0, end: 60 };
  const bad: object[] = [
    { policyId: "" }, { policyId: "UPPER" }, { policyId: "a".repeat(65) }, { policyId: 1 },
    { level: "environment" }, { level: "resource_group" }, { level: "nope" },
    // dropping these would save a wider rule than was asked for, so they are refused, not dropped
    { environment: "prod" }, { resourceGroup: "rg" },
    { accountId: ACCOUNT }, { action: "aws.s3.block_public_access" },
    { level: "account" }, { level: "account", accountId: "abc" }, { level: "account", accountId: ACCOUNT, action: "a.b" },
    { level: "action" }, { level: "action", action: "bad action" },
    { mode: "AUTO" }, { approvals: -1 }, { approvals: 6 }, { approvals: 1.5 }, { approvals: "2" },
    { approvalTtlMinutes: 4 }, { approvalTtlMinutes: 10081 }, { approvalTtlMinutes: "60" },
    { expiresAt: "yesterday" }, { expiresAt: "2026-01-01T00:00:00Z" }, { expiresAt: 5 },
    { disabled: "yes" }, { windows: {} }, { windows: Array(15).fill(window) },
    { windows: [{ ...window, tz: "" }] }, { windows: [{ ...window, tz: "Mars/Base" }] },
    { windows: [{ ...window, days: [] }] }, { windows: [{ ...window, days: [7] }] },
    { windows: [{ ...window, start: 1440 }] }, { windows: [{ ...window, end: 0 }] }, { windows: [{ ...window, end: 1441 }] },
  ];
  for (const b of bad) {
    const p = create(b);
    assert.equal(!p.ok && p.status, 400, JSON.stringify(b));
  }
  assert.ok(create({ level: "action", action: "aws.s3.block_public_access", accountId: ACCOUNT }).ok);
});

test("kill switch bodies: engaged is required, engaging needs a reason, releasing does not", () => {
  for (const b of [{}, { engaged: "true" }, { engaged: true }, { engaged: true, reason: "  " }, { engaged: false, accountId: "abc" },
    { engaged: false, accountId: 5 }, { engaged: false, reason: 5 }]) {
    const p = set(b);
    assert.equal(!p.ok && p.status, 400, JSON.stringify(b));
  }
  const release = set({ engaged: false });
  assert.deepEqual(release.ok && JSON.parse(release.body ?? "null"), { accountId: "", engaged: false, reason: "" });
});

const stored = {
  policyId: "tenant", version: 2, level: "tenant", accountId: "", environment: "", resourceGroup: "", action: "",
  mode: "MANUAL", approvals: 0, windows: null, disabled: false, createdBy: "a@client.example.test", createdAt: "2026-12-01T00:00:00Z",
};
const sw = { accountId: "", engaged: true, actor: "a@client.example.test", reason: "incident", updatedAt: "2026-12-01T00:00:00Z" };

test("responses keep only listed fields", () => {
  assert.deepEqual(shapePolicies({ policies: [{ ...stored, secret: "S", tenantId: "T" }], extra: "S" }), { policies: [stored] });
  const windowed = { ...stored, windows: [{ tz: "UTC", days: [1], start: 0, end: 60, secret: "S" }] };
  assert.deepEqual(shapePolicies({ policies: [windowed] }).policies[0].windows, [{ tz: "UTC", days: [1], start: 0, end: 60 }]);
  assert.deepEqual(shapeKillSwitches({ switches: [{ ...sw, tenantId: "T" }], extra: "S" }), { switches: [sw] });
});

test("a malformed upstream body is an error, never an empty list", () => {
  assert.equal(validatePolicies({ policies: [] }), null);
  assert.equal(validatePolicies({ policies: [stored] }), null);
  for (const b of [null, [], {}, { policies: null }, { policies: "x" }, { policies: [null] }, { policies: [{}] },
    { policies: [{ ...stored, mode: undefined }] }, { policies: [{ ...stored, disabled: "false" }] },
    { policies: [{ ...stored, windows: [{ tz: "UTC" }] }] }]) {
    assert.notEqual(validatePolicies(b), null, JSON.stringify(b));
  }
  assert.equal(validateKillSwitches({ switches: [sw] }), null);
  for (const b of [null, {}, { switches: null }, { switches: [{}] }, { switches: [{ ...sw, engaged: "true" }] }, { switches: [{ ...sw, accountId: undefined }] }]) {
    assert.notEqual(validateKillSwitches(b), null, JSON.stringify(b));
  }
});

test("each refusal reads differently, and only a write can claim an unknown result", () => {
  const messages = [
    governanceProblem(401, "authentication_required", true),
    governanceProblem(403, "mfa_required", true),
    governanceProblem(403, "organisation_admin_only", true),
    governanceProblem(404, undefined, true),
    governanceProblem(409, "another change to this policy was saved first; retry", true),
    governanceProblem(503, "backend_error", true),
    governanceProblem(504, "backend_timeout", true),
    governanceProblem(400, "invalid policy: approvals must be 0..5", true),
  ];
  assert.equal(new Set(messages).size, messages.length, messages.join("\n"));
  assert.match(messages[1], /authenticator/);
  assert.match(messages[5], /[Nn]othing was changed/);
  assert.match(messages[6], /may|unknown/);
  assert.match(messages[7], /approvals must be 0\.\.5/);
});

test("both routes bind the plan functions and the upstream checks", () => {
  for (const [file, list, write, validate, shape] of [
    ["policies", "planPolicyList", "planPolicyCreate", "validatePolicies", "shapePolicies"],
    ["kill-switch", "planKillSwitchList", "planKillSwitchSet", "validateKillSwitches", "shapeKillSwitches"],
  ]) {
    const src = readFileSync(path.join(process.cwd(), `app/api/remediation/${file}/route.ts`), "utf8");
    const get = src.slice(src.indexOf("export async function GET("), src.indexOf("export async function POST("));
    const post = src.slice(src.indexOf("export async function POST("));
    assert.match(get, new RegExp(`${list}\\(session\\.role\\)`), file);
    assert.match(get, new RegExp(`validate: ${validate}, transform: ${shape}`), file);
    assert.match(post, new RegExp(`${write}\\(session\\.role, await req\\.text\\(\\)`), file);
    assert.match(post, /body: plan\.body/, file);
    assert.doesNotMatch(src, /tenantId|searchParams/, file);
  }
});
