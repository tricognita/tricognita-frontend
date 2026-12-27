import { test } from "node:test";
import assert from "node:assert/strict";
import { componentsPath, fetchSboms, formatLabel, submitSbom, vulnerabilityNote } from "./sboms";

test("a component without a match is never called safe", () => {
  const d = { findings: 0, complete: true, as_of: null };
  assert.match(vulnerabilityNote({ ...d, status: "NOT_ASSESSED" }), /not assessed/);
  assert.match(vulnerabilityNote({ ...d, status: "available", findings: 1 }), /1 open package vulnerability .*not known to be safe/);
  assert.match(vulnerabilityNote({ ...d, status: "available", complete: false }), /matches may be missing/);
});

test("only the filters in use are in the address", () => {
  assert.equal(componentsPath({ q: "", sbom: "", vulnerable: false, offset: 0 }), "/api/code/components");
  assert.equal(componentsPath({ q: "a&b", sbom: "x", vulnerable: true, offset: 100 }), "/api/code/components?q=a%26b&sbom=x&vulnerable=1&offset=100");
});

test("an unreadable list is an error; a refusal says what to do", async () => {
  globalThis.fetch = (async () => Response.json({ sboms: [{}] })) as typeof fetch;
  await assert.rejects(fetchSboms(), /not readable/);
  globalThis.fetch = (async () => Response.json({ error: "no_components" }, { status: 400 })) as typeof fetch;
  await assert.rejects(submitSbom("a", new File(["{}"], "a.json")), /lists no components/);
  globalThis.fetch = (async () => Response.json({ error: "x" }, { status: 403 })) as typeof fetch;
  await assert.rejects(submitSbom("a", new File(["{}"], "a.json")), /role does not allow/);
});

test("a document made here says from what", () => {
  assert.equal(formatLabel({ format: "npm", generated: true }), "Made from package-lock.json");
  assert.equal(formatLabel({ format: "spdx", generated: false }), "SPDX");
});
