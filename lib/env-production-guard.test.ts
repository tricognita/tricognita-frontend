import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";

const nodeRequire = createRequire(join(process.cwd(), "package.json"));
const serverOnly = nodeRequire.resolve("server-only");
nodeRequire.cache[serverOnly] = { id: serverOnly, filename: serverOnly, loaded: true, exports: {}, children: [], paths: [] } as unknown as NodeModule;
const { forbiddenProductionEnv } = nodeRequire("./lib/env.ts") as typeof import("./env");

test("CLOUD-2: demo, seed and bootstrap variables are named in production", () => {
  const env = {
    VERCEL_ENV: "production",
    DEMO_ADMIN_PASSWORD: "x", DEMO_ADMIN_EMAIL: "x", SEED_TENANT: "x", BOOTSTRAP_RESET_TOKEN: "x",
    SESSION_SECRET: "x", DEMO_ADMIN_NAME: "",
  };
  assert.deepEqual(forbiddenProductionEnv(env), ["BOOTSTRAP_RESET_TOKEN", "DEMO_ADMIN_EMAIL", "DEMO_ADMIN_PASSWORD", "SEED_TENANT"]);
});

test("preview and staging deployments are not flagged; the result never carries values", () => {
  assert.deepEqual(forbiddenProductionEnv({ VERCEL_ENV: "preview", DEMO_ADMIN_PASSWORD: "x" }), []);
  assert.deepEqual(forbiddenProductionEnv({ DEMO_ADMIN_PASSWORD: "x" }), []);
  const out = forbiddenProductionEnv({ VERCEL_ENV: "production", DEMO_ADMIN_PASSWORD: "value-must-not-appear" });
  assert.ok(!JSON.stringify(out).includes("value-must-not-appear"));
});
