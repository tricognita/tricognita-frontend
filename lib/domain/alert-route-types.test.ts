import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ALERT_ROUTE_TYPES,
  JIRA_ASSIGNEE_MAP_MAX_BYTES,
  JIRA_ASSIGNEE_MAP_MAX_ENTRIES,
  alertRouteType,
  buildAlertRouteConfig,
  buildRouteConfig,
  validateJiraAssigneeRows,
} from "./alert-route-types";

const spec = (t: string) => alertRouteType(t)!;

test("the form offers every route type the API accepts", () => {
  assert.deepEqual(ALERT_ROUTE_TYPES.map((t) => t.type).sort(), ["datadog", "email", "jira", "pagerduty", "sentinel", "servicenow", "slack", "splunk", "webhook"]);
});

test("every token, key and secret is typed into a password field", () => {
  for (const t of ALERT_ROUTE_TYPES)
    for (const f of t.fields)
      if (/token|secret|password|api_key|routing_key|webhook_url/.test(f.key)) assert.equal(f.secret, true, `${t.type}.${f.key}`);
});

test("only this type's fields are sent, trimmed, without blanks", () => {
  assert.deepEqual(
    buildRouteConfig(spec("splunk"), { base_url: " https://splunk.example.com ", hec_token: "t", index: " ", api_key: "from another type" }),
    { base_url: "https://splunk.example.com", hec_token: "t" },
  );
});

test("the form is not ready while a required field is missing or an address is not https", () => {
  assert.equal(buildRouteConfig(spec("splunk"), { base_url: "https://splunk.example.com" }), null);
  assert.equal(buildRouteConfig(spec("splunk"), { base_url: "http://splunk.example.com", hec_token: "t" }), null);
  assert.deepEqual(buildRouteConfig(spec("slack"), { webhook_url: "https://hooks.example.com/x" }), { webhook_url: "https://hooks.example.com/x" });
});

test("Jira assignee map normalises e-mails, skips blank rows, and omits assignee_map when empty", () => {
  assert.deepEqual(
    buildAlertRouteConfig(spec("jira"), { base_url: "https://jira.example.com", project_key: "SEC" }, { assigneeMapRows: [] }),
    { ok: true, config: { base_url: "https://jira.example.com", project_key: "SEC" } },
  );
  assert.deepEqual(
    buildAlertRouteConfig(
      spec("jira"),
      { base_url: "https://jira.example.com", project_key: "SEC" },
      {
        assigneeMapRows: [
          { email: " ", accountId: " " },
          { email: " Owner@Example.com ", accountId: " acct:123._- " },
        ],
      },
    ),
    {
      ok: true,
      config: {
        base_url: "https://jira.example.com",
        project_key: "SEC",
        assignee_map: { "owner@example.com": "acct:123._-" },
      },
    },
  );
});

test("Jira assignee map enforces entry, byte, email, duplicate and account id limits without echoing values", () => {
  const partial = validateJiraAssigneeRows([{ email: "owner@example.com", accountId: "" }]);
  assert.equal(partial.ok, false);
  assert.ok(!partial.message.includes("owner@example.com"));

  const badEmail = validateJiraAssigneeRows([{ email: "bad-email", accountId: "acct-1" }]);
  assert.equal(badEmail.ok, false);
  assert.ok(!badEmail.message.includes("bad-email"));

  const badId = validateJiraAssigneeRows([{ email: "owner@example.com", accountId: "bad id!" }]);
  assert.equal(badId.ok, false);
  assert.ok(!badId.message.includes("bad id!"));

  const dup = validateJiraAssigneeRows([
    { email: "Owner@example.com", accountId: "acct-1" },
    { email: "owner@example.com", accountId: "acct-2" },
  ]);
  assert.equal(dup.ok, false);
  assert.ok(!dup.message.includes("owner@example.com"));

  const tooMany = Array.from({ length: JIRA_ASSIGNEE_MAP_MAX_ENTRIES + 1 }, (_, i) => ({
    email: `u${i}@example.com`,
    accountId: `a${i}`,
  }));
  assert.equal(validateJiraAssigneeRows(tooMany).ok, false);

  const tooBig = Array.from({ length: 35 }, (_, i) => ({
    email: `user-${i}@example.com`,
    accountId: "a".repeat(120),
  }));
  const bigResult = validateJiraAssigneeRows(tooBig);
  assert.equal(bigResult.ok, false);
  assert.ok(bigResult.message.includes(String(JIRA_ASSIGNEE_MAP_MAX_BYTES)));
});

test("ServiceNow config includes assign_by_email boolean", () => {
  const base = { base_url: "https://sn.example.com", username: "svc", password: "pw" };
  assert.deepEqual(buildAlertRouteConfig(spec("servicenow"), base, { assignByEmail: true }), {
    ok: true,
    config: { ...base, assign_by_email: true },
  });
  assert.deepEqual(buildAlertRouteConfig(spec("servicenow"), base, { assignByEmail: false }), {
    ok: true,
    config: { ...base, assign_by_email: false },
  });
});
