import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// lib/env imports Next's `server-only` guard; neutralise it for this file only (same approach as jit-token-sat.test.ts).
const nodeRequire = createRequire(join(process.cwd(), "package.json"));
const serverOnly = nodeRequire.resolve("server-only");
nodeRequire.cache[serverOnly] = { id: serverOnly, filename: serverOnly, loaded: true, exports: {}, children: [], paths: [] } as unknown as NodeModule;
const { PUBLIC_API, apiRequiredRoles } = nodeRequire("./lib/api-authz.ts") as typeof import("./api-authz");
const { checkEnv, validateEnv } = nodeRequire("./lib/env.ts") as typeof import("./env");

const ROOT = process.cwd();

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    if (n === "node_modules" || n === ".next" || n.startsWith(".")) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out); else if (/\.(ts|tsx)$/.test(n)) out.push(p);
  }
  return out;
}

test("the static-token bootstrap route no longer exists and is not classified public", () => {
  assert.equal(existsSync(join(ROOT, "app/api/auth/bootstrap-reset/route.ts")), false);
  assert.equal(PUBLIC_API.some((p) => p.includes("bootstrap-reset")), false);
  for (const m of ["GET", "POST"]) assert.notEqual(apiRequiredRoles("/api/auth/bootstrap-reset", m), "public", m);
});

test("no application source can reach the user store through a static bootstrap token", () => {
  const files = [...walk(join(ROOT, "app")), ...walk(join(ROOT, "lib")), join(ROOT, "middleware.ts")]
    .filter((f) => !/\.(test|idtest)\.ts$/.test(f));
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    assert.equal(/forceUpdatePassword/.test(src), false, `${f} still references forceUpdatePassword`);
    assert.equal(/BOOTSTRAP_RESET_TOKEN/.test(src), false, `${f} still reads BOOTSTRAP_RESET_TOKEN`);
  }
});

test("env validation passes without BOOTSTRAP_RESET_TOKEN and DEMO_ADMIN_PASSWORD", () => {
  const keep = { ...process.env };
  try {
    delete process.env.BOOTSTRAP_RESET_TOKEN; delete process.env.DEMO_ADMIN_PASSWORD;
    delete process.env.NEXT_PHASE;
    process.env.SENTINEL_JIT_SECRET = "j".repeat(40);
    process.env.SESSION_SECRET = "s".repeat(40);
    process.env.SENTINEL_API_URL = "http://127.0.0.1:1";
    assert.doesNotThrow(() => validateEnv());
    const r = checkEnv();
    assert.equal(r.ok, true);
    assert.deepEqual(r.required.map((x) => x.key).sort(), ["SENTINEL_API_URL", "SENTINEL_JIT_SECRET", "SESSION_SECRET"]);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in keep)) delete process.env[k];
    Object.assign(process.env, keep);
  }
});
