/**
 * isPlausibleEmail must accept exactly what the old regex accepted (for addresses within the length cap)
 * and must stay linear-time on hostile input. The old pattern is kept here only as the reference.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { MAX_EMAIL_LENGTH, isPlausibleEmail } from "./email-format";

const OLD_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ROOT = process.cwd();

test("ordinary addresses are accepted", () => {
  for (const ok of ["a@b.co", "alpha.admin@client.example.test", "nithishgg8+tri-alpha-admin@gmail.com", "x@y.z.w", "ünï@exämple.com"]) {
    assert.equal(isPlausibleEmail(ok), true, ok);
  }
});

test("malformed addresses are refused", () => {
  for (const bad of ["", "a", "a@", "@b.c", "a@b", "a@b.", "a@.b", "a@@b.c", "a@b@c.d", "a b@c.d", "a@b .c", "a@b.c\n", " a@b.c", "a@b.c ", "a\t@b.c", " a@b.c", "a@b.c "]) {
    assert.equal(isPlausibleEmail(bad), false, JSON.stringify(bad));
  }
  for (const notString of [undefined, null, 42, {}] as unknown[]) assert.equal(isPlausibleEmail(notString as string), false);
});

test("the length cap is the RFC 5321 limit", () => {
  const local = "a".repeat(MAX_EMAIL_LENGTH - "@b.co".length);
  assert.equal(isPlausibleEmail(`${local}@b.co`), true);
  assert.equal(isPlausibleEmail(`a${local}@b.co`), false);
});

test("exhaustive: identical to the old pattern for every string up to 7 characters over a hostile alphabet", () => {
  const alphabet = ["a", ".", "@", " ", "\t", " "];
  let checked = 0;
  const walk = (prefix: string, depth: number): void => {
    if (OLD_EMAIL_RE.test(prefix) !== isPlausibleEmail(prefix)) {
      assert.fail(`disagreement on ${JSON.stringify(prefix)}: old=${OLD_EMAIL_RE.test(prefix)} new=${isPlausibleEmail(prefix)}`);
    }
    checked++;
    if (depth === 0) return;
    for (const c of alphabet) walk(prefix + c, depth - 1);
  };
  walk("", 7);
  assert.ok(checked > 300_000, `only ${checked} strings checked`);
});

test("hostile input stays fast: the strings that took the old pattern seconds are refused in milliseconds", () => {
  const hostile = ["x@" + "a.".repeat(128_000) + " ", "x@" + ".".repeat(500_000) + " ", "a".repeat(1_000_000), "a@" + "b.".repeat(600_000)];
  const started = process.hrtime.bigint();
  for (const h of hostile) assert.equal(isPlausibleEmail(h), false);
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  assert.ok(ms < 250, `took ${ms.toFixed(1)} ms`);
});

test("the public sign-in route and the account routes use the guarded check, not their own pattern", () => {
  for (const rel of ["app/api/auth/login/route.ts", "app/api/auth/register/route.ts", "app/api/auth/users/route.ts"]) {
    const src = readFileSync(join(ROOT, rel), "utf8");
    assert.ok(src.includes("isPlausibleEmail("), `${rel} must call isPlausibleEmail`);
    assert.ok(!/\[\^\\s@\]\+@/.test(src), `${rel} must not define its own email regex`);
  }
});
