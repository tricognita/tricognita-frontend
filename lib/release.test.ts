import { test } from "node:test";
import assert from "node:assert/strict";
import { getReleaseInfo } from "./release";

test("getReleaseInfo detects staging when VERCEL_PROJECT_PRODUCTION_URL is staging.tricognita.com", () => {
  const prevUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  const prevAppEnv = process.env.NEXT_PUBLIC_APP_ENV;
  const prevSha = process.env.NEXT_PUBLIC_BUILD_SHA;
  try {
    delete process.env.NEXT_PUBLIC_APP_ENV;
    process.env.VERCEL_PROJECT_PRODUCTION_URL = "staging.tricognita.com";
    process.env.NEXT_PUBLIC_BUILD_SHA = "e76b4160cd33";
    const info = getReleaseInfo();
    assert.equal(info.env, "staging");
    assert.equal(info.sha, "e76b4160");
  } finally {
    if (prevUrl === undefined) delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
    else process.env.VERCEL_PROJECT_PRODUCTION_URL = prevUrl;
    if (prevAppEnv === undefined) delete process.env.NEXT_PUBLIC_APP_ENV;
    else process.env.NEXT_PUBLIC_APP_ENV = prevAppEnv;
    if (prevSha === undefined) delete process.env.NEXT_PUBLIC_BUILD_SHA;
    else process.env.NEXT_PUBLIC_BUILD_SHA = prevSha;
  }
});
