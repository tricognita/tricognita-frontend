import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DISABLED_API, isDisabledApi, apiRequiredRoles, roleMayCallApi } from "./api-authz";

// G-1: /api/guard/* is not released. Hiding the UI is not disabling the feature, so the BFF boundary refuses it.

test("/api/guard and everything under it is disabled; look-alike paths are not swallowed", () => {
  assert.deepEqual(DISABLED_API, ["/api/guard"]);
  for (const p of ["/api/guard", "/api/guard/", "/api/guard/proxy", "/api/guard/report/eu-ai-act", "/api/guard/x/y"]) assert.equal(isDisabledApi(p), true, p);
  for (const p of ["/api/guardian", "/api/aria/guard", "/api/findings"]) assert.equal(isDisabledApi(p), false, p);
});

test("no role, in any tenant, may call a disabled path with any method", () => {
  for (const p of ["/api/guard/proxy", "/api/guard/policies", "/api/guard/stats", "/api/guard/interactions", "/api/guard/report/cert-in"]) {
    for (const m of ["GET", "POST", "PATCH", "DELETE"]) {
      assert.equal(apiRequiredRoles(p, m), "deny", `${m} ${p}`);
      for (const role of ["ADMIN", "SECOPS", "SOC_LEAD", "DEVSECOPS", "AUDITOR", "CLOUD_ENGINEER", "VIEWER", "CLIENT", "DESIGNER", "RED_TEAMER", "FINOPS_ANALYST", "", null, undefined]) {
        assert.equal(roleMayCallApi(role as string, p, m), false, `${role} ${m} ${p}`);
      }
    }
  }
});

test("the edge answers 404 to everyone before any session logic", () => {
  const src = readFileSync(new URL("../middleware.ts", import.meta.url), "utf8");
  const disabled = src.indexOf("isDisabledApi(pathname)");
  assert.ok(disabled > 0, "middleware must check isDisabledApi");
  assert.ok(disabled < src.indexOf("verifySessionOutcome(token)"), "the disabled check precedes the session check");
  assert.match(src.slice(disabled, disabled + 200), /status: 404/);
});

test("the route handler refuses again before touching the session or Go (defence in depth)", () => {
  const src = readFileSync(new URL("../app/api/guard/[[...path]]/route.ts", import.meta.url), "utf8");
  const refuse = src.indexOf("isDisabledApi(");
  assert.ok(refuse > 0);
  assert.ok(refuse < src.indexOf("await cookies()"), "refusal precedes the session read");
  assert.ok(refuse < src.indexOf("fetch("), "refusal precedes any upstream call");
  assert.match(src.slice(refuse, refuse + 260), /status: 404/);
});
