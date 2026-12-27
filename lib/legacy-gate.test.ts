import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { legacyDecision, legacyDemoEnabled, LEGACY_ALLOWED, LEGACY_REDIRECTS, LEGACY_UNAVAILABLE } from "./legacy-gate";
import { PLATFORM_ONLY_PAGES } from "./dashboard-authz";

function pages(dir: string, base = ""): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir)) {
    const full = path.join(dir, e);
    if (statSync(full).isDirectory()) out.push(...pages(full, `${base}/${e}`));
    else if (e === "page.tsx") out.push(base || "/");
  }
  return out;
}

test("every page under app/dashboard/(legacy) is classified: allowed, redirected or unavailable", () => {
  const routes = pages("app/dashboard/(legacy)").map((r) => (r === "/" ? "/dashboard" : `/dashboard${r}`));
  assert.ok(routes.length > 30, "walk found the legacy tree");
  const unclassified: string[] = [];
  for (const r of routes) {
    if (r === "/dashboard") continue; // middleware sends it to Overview
    const listed = LEGACY_ALLOWED.includes(r) || r in LEGACY_REDIRECTS || LEGACY_UNAVAILABLE.includes(r);
    if (!listed) unclassified.push(r);
  }
  assert.deepEqual(unclassified, [], "classify new legacy routes in lib/legacy-gate.ts");
});

test("every product page on disk is served", () => {
  const routes = pages("app/dashboard/(product)").map((r) => `/dashboard${r.replace(/\[[^\]]+\]/g, "x1")}`);
  assert.ok(routes.length > 40, "walk found the product tree");
  assert.deepEqual(routes.filter((r) => legacyDecision(r).kind !== "allow"), [], "add new product pages to PRODUCT_PREFIXES");
});

test("the allow-list is exactly the platform operator consoles", () => {
  assert.deepEqual([...LEGACY_ALLOWED].sort(), [...PLATFORM_ONLY_PAGES].sort());
});

test("no legacy route is served unless allow-listed (production)", () => {
  for (const r of pages("app/dashboard/(legacy)").map((x) => `/dashboard${x}`)) {
    if (r === "/dashboard/") continue;
    const d = legacyDecision(r);
    if (LEGACY_ALLOWED.includes(r)) assert.equal(d.kind, "allow", r);
    else assert.notEqual(d.kind, "allow", `${r} must not be served`);
  }
});

test("redirect targets are live product routes, never legacy ones", () => {
  for (const [from, to] of Object.entries(LEGACY_REDIRECTS)) {
    assert.equal(legacyDecision(to).kind, "allow", `${from} -> ${to}`);
  }
});

test("sub-paths and trailing slashes of a gated route are gated; lookalikes are not allowed through", () => {
  assert.equal(legacyDecision("/dashboard/aria/anything").kind, "unavailable");
  assert.equal(legacyDecision("/dashboard/soc/").kind, "unavailable");
  assert.equal(legacyDecision("/dashboard/guard/policies").kind, "unavailable");
  assert.equal(legacyDecision("/dashboard/totally-new-page").kind, "unavailable");
  assert.equal(legacyDecision("/dashboard/admin/platformer").kind, "unavailable");
  assert.deepEqual(legacyDecision("/dashboard/compliance/x"), { kind: "redirect", to: "/dashboard/controls" });
});

test("the bare /dashboard/evidence URL lands on the live evidence screen, not the unavailable page", () => {
  assert.deepEqual(legacyDecision("/dashboard/evidence"), { kind: "redirect", to: "/dashboard/reports/evidence" });
  assert.deepEqual(legacyDecision("/dashboard/evidence/"), { kind: "redirect", to: "/dashboard/reports/evidence" });
  assert.equal(legacyDecision("/dashboard/evidencex").kind, "unavailable");
});

test("the old attack graph address lands on the live attack paths screen", () => {
  assert.deepEqual(legacyDecision("/dashboard/attack-graph"), { kind: "redirect", to: "/dashboard/attack-paths" });
  for (const p of ["/dashboard/attack-paths", "/dashboard/security-graph"]) assert.equal(legacyDecision(p).kind, "allow", p);
});

test("product pages and the front door pass", () => {
  for (const r of ["/dashboard", "/dashboard/overview", "/dashboard/controls/c-1", "/dashboard/findings/f1", "/dashboard/reports/evidence", "/dashboard/account/security", "/dashboard/admin/users", "/dashboard/alert-deliveries", "/dashboard/assets/changes", "/dashboard/ownership", "/dashboard/vulnerabilities", "/dashboard/containers", "/dashboard/beta-unavailable", "/dashboard/code-security"]) {
    assert.equal(legacyDecision(r).kind, "allow", r);
  }
});

test("pages that replaced a legacy one are served, and the old address leads there", () => {
  for (const r of ["/dashboard/data-security", "/dashboard/kubernetes", "/dashboard/threats", "/dashboard/coverage", "/dashboard/account/plan"]) assert.equal(legacyDecision(r).kind, "allow", r);
  assert.deepEqual(legacyDecision("/dashboard/dspm"), { kind: "redirect", to: "/dashboard/data-security" });
  assert.deepEqual(legacyDecision("/dashboard/k8s"), { kind: "redirect", to: "/dashboard/kubernetes" });
  assert.deepEqual(legacyDecision("/dashboard/plan"), { kind: "redirect", to: "/dashboard/account/plan" });
  // Different things: a lookup of outside addresses and an operator's queue are not the threats page.
  for (const r of ["/dashboard/threat-intel", "/dashboard/soc"]) assert.equal(legacyDecision(r).kind, "unavailable", r);
});

test("the demo opt-in never works in a production build", () => {
  assert.equal(legacyDemoEnabled({ NODE_ENV: "production", NEXT_PUBLIC_ENABLE_LEGACY_DASHBOARD: "true" }), false);
  assert.equal(legacyDemoEnabled({ NODE_ENV: "development", NEXT_PUBLIC_ENABLE_LEGACY_DASHBOARD: "true" }), true);
  assert.equal(legacyDemoEnabled({ NODE_ENV: "development" }), false);
  assert.equal(legacyDecision("/dashboard/aria", true).kind, "allow");
});
