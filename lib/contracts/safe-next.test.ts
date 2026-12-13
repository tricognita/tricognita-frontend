import { test } from "node:test";
import assert from "node:assert/strict";
import { safeNext } from "../safe-next";

test("same-origin paths are kept (path, query and fragment only)", () => {
  assert.equal(safeNext("/dashboard/findings?sev=high#top"), "/dashboard/findings?sev=high#top");
  assert.equal(safeNext("/controls/TC-DATA-02"), "/controls/TC-DATA-02");
});

test("absent or empty falls back", () => {
  assert.equal(safeNext(null), "/dashboard");
  assert.equal(safeNext(undefined), "/dashboard");
  assert.equal(safeNext(""), "/dashboard");
});

// Regression: "/\t/evil.com" passed the old prefix check and resolved to https://evil.com after login.
test("every cross-origin form is refused, including browser-normalised ones", () => {
  for (const evil of [
    "//evil.com", "/\\evil.com", "\\\\evil.com", "https://evil.com", "http:evil.com", "javascript:alert(1)",
    "/\t/evil.com", "/\n/evil.com", "/\r/evil.com", "/\t\\evil.com", "\t//evil.com", " //evil.com",
    "/\u0000/evil.com", "/\u007f/evil.com", "evil.com", "dashboard",
  ]) {
    const out = safeNext(evil);
    assert.equal(out, "/dashboard", JSON.stringify(evil));
    assert.equal(new URL(out, "https://app.example").origin, "https://app.example");
  }
});

test("percent-encoded tricks stay on this origin", () => {
  for (const s of ["/%2F%2Fevil.com", "/%09/evil.com", "/%5Cevil.com"]) {
    const out = safeNext(s);
    assert.equal(new URL(out, "https://app.example").origin, "https://app.example", s);
  }
});
