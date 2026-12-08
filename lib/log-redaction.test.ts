import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// Static guard (a source check, NOT a capture of runtime logs): no console call in the authentication path may pass
// a request body, password, one-time code, token, cookie or secret as an argument. Messages are literals; the only
// variables allowed are request ids and event/error TYPES.
const ROOT = join(__dirname, "..");
const SENSITIVE = /\b(body|password|passwd|mfaCode|code|token|refreshToken|accessToken|cookie|cookies|secret|apiKey|authorization|headers|req)\b/;

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.ts$/.test(n) && !/\.test\.ts$/.test(n)) out.push(p);
  }
  return out;
}
/** Remove string-literal text so only identifiers passed as arguments are checked. */
function stripLiterals(s: string): string {
  return s.replace(/`(?:\\.|\$\{[^}]*\}|[^`\\])*`/g, (m) => (m.match(/\$\{([^}]*)\}/g) ?? []).join(" ")).replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/'(?:\\.|[^'\\])*'/g, "''");
}

const FILES = [...walk(join(ROOT, "app/api/auth")), join(ROOT, "lib/token-store.ts"), join(ROOT, "lib/server-audit.ts"), join(ROOT, "lib/redis-client.ts"), join(ROOT, "middleware.ts")];

test("authentication-path console calls never pass bodies, passwords, codes, tokens, cookies or secrets", () => {
  const bad: string[] = [];
  for (const f of FILES) {
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(/console\.(?:log|info|warn|error|debug)\(([\s\S]*?)\);/g)) {
      const args = stripLiterals(m[1]);
      if (SENSITIVE.test(args)) bad.push(`${f.replace(ROOT + "/", "")}: console(${m[1].trim().slice(0, 80)})`);
    }
  }
  assert.deepEqual(bad, []);
});

test("the guard itself catches a leak (negative control)", () => {
  const leaky = 'console.error("login failed", body.password);';
  const m = /console\.(?:log|info|warn|error|debug)\(([\s\S]*?)\);/.exec(leaky)!;
  assert.ok(SENSITIVE.test(stripLiterals(m[1])));
  const fine = 'console.error(`[auth/login] rid=${rid} internal error`);';
  const m2 = /console\.(?:log|info|warn|error|debug)\(([\s\S]*?)\);/.exec(fine)!;
  assert.ok(!SENSITIVE.test(stripLiterals(m2[1])));
});
