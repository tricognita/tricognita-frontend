import test from "node:test";
import assert from "node:assert/strict";
import type { Control } from "@/lib/domain";
import { controlPanel } from "./finding-control";
import { mapControlFindings } from "./api/findings";

const f = { controlId: "TC-DATA-02", controlName: "Storage blocks public access", expected: "public access blocked" };
const ctl = { id: "TC-DATA-02", name: "Storage blocks public access" } as unknown as Control;

test("D-2: the catalogue control wins when it loaded", () => {
  assert.equal(controlPanel(f, { data: ctl, isLoading: false }).kind, "catalogue");
});

test("D-2: loading shows loading, not an empty panel", () => {
  assert.equal(controlPanel(f, { data: undefined, isLoading: true }).kind, "loading");
});

test("D-2: a refused or failed catalogue read still names the control from the finding", () => {
  const p = controlPanel(f, { data: undefined, isLoading: false, error: new Error("not authorised to controls") });
  assert.deepEqual(p, { kind: "summary", id: "TC-DATA-02", name: "Storage blocks public access", expected: "public access blocked", catalogue: "failed" });
});

test("D-2: a control absent from the catalogue falls back to the id when the name is unknown", () => {
  const p = controlPanel({ controlId: "TC-X-1" }, { data: null, isLoading: false });
  assert.deepEqual(p, { kind: "summary", id: "TC-X-1", name: "TC-X-1", expected: undefined, catalogue: "missing" });
});

test("D-2: no control id means nothing to show", () => {
  assert.equal(controlPanel({ controlId: "" }, { data: null, isLoading: false }).kind, "none");
});

test("D-2: the findings mapper keeps the control name when the catalogue is not available", () => {
  const [x] = mapControlFindings([{ id: "a::b", controlId: "TC-DATA-02", controlName: "Storage blocks public access", resource: { id: "b" } }], []);
  assert.equal(x.controlName, "Storage blocks public access");
});
