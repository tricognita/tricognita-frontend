import assert from "node:assert/strict";
import { test } from "node:test";
import { ALERT_ROUTE_TYPES, alertRouteType, buildRouteConfig } from "./alert-route-types";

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
