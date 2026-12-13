/**
 * Production must read the real API. These tests load the data-source switches
 * in a fresh process with production-like settings and assert that demo or
 * fixture data cannot be selected (the "Demo data. Acme Technologies" banner).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const SWITCHES = ["NEXT_PUBLIC_DATA_SOURCE", "NEXT_PUBLIC_DEMO_MODE", "NEXT_PUBLIC_VERCEL_ENV", "NODE_ENV"];

function load(mod: string, settings: Record<string, string>, expr: string) {
  const base: NodeJS.ProcessEnv = { ...process.env };
  for (const k of SWITCHES) delete base[k];
  return spawnSync(
    process.execPath,
    ["--conditions", "react-server", "--import", "tsx", "-e", // Node >= 22.18 strips TypeScript natively and loads the .ts file as CommonJS, so its named exports arrive
    // under `default`; Node 20 + tsx exposes them directly. Normalise so the test is runtime-independent.
    `import(${JSON.stringify(mod)}).then((ns)=>{const m=(ns.default&&typeof ns.default==="object")?{...ns.default,...ns}:ns;console.log(${expr})})`],
    { env: { ...base, ...settings }, encoding: "utf8", cwd: process.cwd() },
  );
}

test("production + NEXT_PUBLIC_DATA_SOURCE=fixtures refuses to load", () => {
  const r = load("./lib/data/source.ts", { NODE_ENV: "production", NEXT_PUBLIC_DATA_SOURCE: "fixtures" }, "m.dataSource.kind");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /not allowed in a production build/);
});

test("Vercel production + fixtures refuses to load", () => {
  const r = load("./lib/data/source.ts", { NEXT_PUBLIC_VERCEL_ENV: "production", NEXT_PUBLIC_DATA_SOURCE: "fixtures" }, "m.dataSource.kind");
  assert.notEqual(r.status, 0);
});

test("production with the variable unset or 'api' uses the API source", () => {
  const cases: Record<string, string>[] = [{ NODE_ENV: "production" }, { NODE_ENV: "production", NEXT_PUBLIC_DATA_SOURCE: "api" }];
  for (const s of cases) {
    const r = load("./lib/data/source.ts", s, "m.dataSource.kind + ':' + m.isFixtureData");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "api:false");
  }
});

test("a production Vercel deployment refuses NEXT_PUBLIC_DEMO_MODE=true", () => {
  const r = load("./lib/demo-mode.ts", { NEXT_PUBLIC_VERCEL_ENV: "production", NEXT_PUBLIC_DEMO_MODE: "true" }, "m.isDemoMode()");
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /not allowed on a production deployment/);
});

test("demo mode is off by default and in production without the flag", () => {
  const r = load("./lib/demo-mode.ts", { NEXT_PUBLIC_VERCEL_ENV: "production" }, "m.isDemoMode()");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "false");
});
