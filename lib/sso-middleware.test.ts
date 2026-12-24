import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";
import { NextRequest } from "next/server";

// middleware pulls in Next's `server-only` guard; neutralise it for this file only (as lib/identity-client.test.ts).
const nodeRequire = createRequire(join(process.cwd(), "package.json"));
const serverOnly = nodeRequire.resolve("server-only");
nodeRequire.cache[serverOnly] = { id: serverOnly, filename: serverOnly, loaded: true, exports: {}, children: [], paths: [] } as unknown as NodeModule;

process.env.SENTINEL_JIT_SECRET ??= "x".repeat(48);
process.env.SESSION_SECRET ??= "s".repeat(48);

test("the sign-on callback is reachable without a session and sends no referrer", async () => {
  const { middleware } = await import("../middleware");
  const res = await middleware(new NextRequest("http://localhost/api/auth/sso/callback?code=c&state=s"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
});

test("sign-on start keeps the same-origin rule of password sign-in", async () => {
  const { middleware } = await import("../middleware");
  for (const path of ["/api/auth/sso/start", "/api/auth/sso/mfa"]) {
    const res = await middleware(new NextRequest(`http://localhost${path}`, { method: "POST", headers: { origin: "https://evil.test" } }));
    assert.equal(res.status, 403, path);
  }
});

test("the development server does not write the callback address, with its code and state, to its log", async () => {
  const { default: config } = await import("../next.config");
  const incoming = typeof config.logging === "object" ? config.logging.incomingRequests : undefined;
  const ignored = typeof incoming === "object" ? (incoming.ignore ?? []) : [];
  assert.ok(ignored.some((re) => re.test("/api/auth/sso/callback?state=s&code=c")));
  assert.ok(!ignored.some((re) => re.test("/api/auth/login")));
});
