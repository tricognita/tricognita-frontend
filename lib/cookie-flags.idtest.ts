import { test } from "node:test";
import assert from "node:assert/strict";
import { sessionCookieOptions, refreshCookieOptions, REFRESH_COOKIE_PATH } from "./auth";
import { clearedAuthCookieValues } from "./session-clear";

function withEnv<T>(v: string, f: () => T): T {
  const prev = process.env.NODE_ENV;
  (process.env as Record<string, string>).NODE_ENV = v;
  try { return f(); } finally { (process.env as Record<string, string>).NODE_ENV = prev ?? ""; }
}

test("production cookies: HttpOnly + Secure; session Lax at /, refresh Strict at /api/auth", () => {
  const s = withEnv("production", sessionCookieOptions);
  const r = withEnv("production", refreshCookieOptions);
  for (const c of [s, r]) { assert.match(c, /(^|; )HttpOnly(;|$)/); assert.match(c, /(^|; )Secure(;|$)/); }
  assert.match(s, /Path=\/(;|$)/); assert.match(s, /SameSite=Lax/);
  assert.match(r, new RegExp(`Path=${REFRESH_COOKIE_PATH}(;|$)`)); assert.match(r, /SameSite=Strict/);
  assert.match(s, /Max-Age=900(;|$)/); assert.match(r, /Max-Age=604800(;|$)/);
});

test("clearing: one header per cookie, the refresh cookie at its current AND its earlier path, all expired", () => {
  const v = clearedAuthCookieValues();
  assert.equal(v.length, 3);
  assert.ok(v.every((x) => /Max-Age=0/.test(x) && /HttpOnly/.test(x)));
  const paths = v.map((x) => /Path=([^;]+)/.exec(x)![1]);
  assert.deepEqual(paths.sort(), ["/", "/api/auth", "/api/auth/refresh"]);
});
