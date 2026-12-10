import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// F1 contract guard: every identity call carries the acting session or is an explicit pre-session (authn) call.
const src = readFileSync(new URL("./users-go.ts", import.meta.url), "utf8");

test("identity client always attaches acting headers", () => {
  assert.match(src, /const acting = opts\.anonymous === true \? \{\} : await actingHeaders\(opts\.authn === true\)/);
  assert.match(src, /\.\.\.acting,/);
});

test("only touchLogin is a pre-session (authn) call; the forced password change carries the session (review F-1)", () => {
  const authnCalls = src.match(/\{ authn: true \}/g) ?? [];
  assert.equal(authnCalls.length, 1);
  assert.match(src, /user\/login", \{ email \}, \{ authn: true \}/);
  assert.doesNotMatch(src, /mode: "complete_reset"[^\n]*authn/);
  // the only session-less call is the one-time-token redemption; nothing else may opt out of the acting token
  assert.equal((src.match(/\{ anonymous: true \}/g) ?? []).length, 1);
  assert.match(src, /"setup-password", \{ token, password \}, \{ anonymous: true \}/);
});

test("acting tenant and role come from the verified session cookie, not from request input", () => {
  assert.match(src, /verifySession\(jar\.get\(sessionCookieName\(\)\)\?\.value\)/);
  assert.match(src, /tenantId: session\.tenantId, role: session\.role/);
});

test("identity calls mint the distinct acting token, not an ordinary API token (review F-5)", () => {
  assert.match(src, /getJitToken\(\{[^}]*acting: true[^}]*\}\)/);
});
