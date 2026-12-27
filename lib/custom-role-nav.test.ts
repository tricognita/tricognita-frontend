import { test } from "node:test";
import assert from "node:assert/strict";
import { navFor, PRODUCT_NAV } from "./product/navigation";
import { parseHeldRole } from "./custom-roles";

const labels = (role: string, held: unknown) => navFor(role, parseHeldRole(held)).flatMap((s) => s.items.map((i) => i.label));

test("the menu shows only what a custom role can open", () => {
  const held = (capabilities: string[], base_role = "VIEWER", retired = false) => ({ base_role, capabilities, retired });
  assert.deepEqual(labels("VIEWER", held(["controls.view"])), ["Overview", "Controls", "Assurance", "Cloud accounts", "Account security"]);
  assert.ok(labels("VIEWER", held(["findings.view"])).includes("Findings"));
  // A role that no longer fits, or cannot be read, leaves only the person's own page.
  for (const bad of [held(["controls.view"], "AUDITOR"), held(["controls.view"], "VIEWER", true), "nonsense"]) {
    assert.deepEqual(labels("VIEWER", bad), ["Account security"]);
  }
  assert.equal(navFor("VIEWER", null), PRODUCT_NAV);
  assert.equal(labels("ADMIN", held([])).length, PRODUCT_NAV.flatMap((s) => s.items).length);
});
