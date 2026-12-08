import { test } from "node:test";
import assert from "node:assert/strict";
import { ORIGIN_HEADER, installOriginAuthFetch, originSecret, withOriginAuth } from "./origin-auth";

const SECRET = "origin-secret-0123456789abcdef-0123456789";
const API = "https://api-staging.example.test";
const env = { API_ORIGIN_SECRET: SECRET };

test("no secret configured: nothing is sent and init is returned untouched", () => {
  const init = { method: "GET" };
  assert.equal(withOriginAuth(`${API}/api/controls`, init, API, {}), init);
});

test("a secret shorter than 32 characters is ignored (misconfiguration must not half-protect)", () => {
  assert.equal(originSecret({ API_ORIGIN_SECRET: "short" }), null);
  assert.equal(withOriginAuth(`${API}/x`, undefined, API, { API_ORIGIN_SECRET: "short" }), undefined);
});

test("the header is added for the Go API origin and existing headers are kept", () => {
  const out = withOriginAuth(`${API}/api/controls?x=1`, { headers: { Authorization: "Bearer t" } }, API, env)!;
  const h = new Headers(out.headers);
  assert.equal(h.get(ORIGIN_HEADER), SECRET);
  assert.equal(h.get("authorization"), "Bearer t");
});

test("the header is NEVER sent to another host (no secret leak to third parties)", () => {
  for (const url of ["https://evil.example/steal", "https://api-staging.example.test.evil.example/x", "http://api-staging.example.test/x", "https://api-staging.example.test:8443/x"]) {
    const out = withOriginAuth(url, { headers: { a: "b" } }, API, env)!;
    assert.equal(new Headers(out.headers).get(ORIGIN_HEADER), null, url);
  }
});

test("withOriginAuth does not mutate the caller's init", () => {
  const init = { headers: { a: "b" } };
  withOriginAuth(`${API}/x`, init, API, env);
  assert.deepEqual(init, { headers: { a: "b" } });
});

test("installed fetch adds the header for API calls only, and installs once", async () => {
  const seen: Array<{ url: string; header: string | null }> = [];
  const target = {
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), header: new Headers(init?.headers).get(ORIGIN_HEADER) });
      return new Response("ok");
    }) as typeof fetch,
  };
  assert.equal(installOriginAuthFetch(target, API, env), true);
  assert.equal(installOriginAuthFetch(target, API, env), false, "second install is a no-op");
  await target.fetch(`${API}/api/controls`);
  await target.fetch("https://other.example/x", { headers: { z: "1" } });
  assert.equal(seen[0].header, SECRET);
  assert.equal(seen[1].header, null);
});

test("with no secret the global fetch is left completely untouched", () => {
  const original = (async () => new Response("ok")) as typeof fetch;
  const target = { fetch: original };
  assert.equal(installOriginAuthFetch(target, API, {}), false);
  assert.equal(target.fetch, original);
});

test("the secret is never exposed to the browser: the variable is not NEXT_PUBLIC_", () => {
  assert.equal(originSecret({ NEXT_PUBLIC_API_ORIGIN_SECRET: SECRET }), null);
});
