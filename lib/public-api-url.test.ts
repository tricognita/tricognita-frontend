import { test } from "node:test";
import assert from "node:assert/strict";

import { publicApiBaseUrl } from "./public-api-url";

test("unset or blank is null, never a guessed host", () => {
  assert.equal(publicApiBaseUrl({}), null);
  assert.equal(publicApiBaseUrl({ PUBLIC_API_BASE_URL: "  " }), null);
});

test("never falls back to the server-side API address", () => {
  assert.equal(publicApiBaseUrl({ SENTINEL_API_URL: "https://origin.internal.example" }), null);
});

test("an https origin is returned without a trailing slash", () => {
  assert.equal(publicApiBaseUrl({ PUBLIC_API_BASE_URL: "https://api.example.com/" }), "https://api.example.com");
  assert.equal(publicApiBaseUrl({ PUBLIC_API_BASE_URL: "https://api.example.com:8443" }), "https://api.example.com:8443");
});

test("plain http is accepted only for localhost outside production", () => {
  assert.equal(publicApiBaseUrl({ PUBLIC_API_BASE_URL: "http://localhost:8787" }), "http://localhost:8787");
  assert.equal(publicApiBaseUrl({ PUBLIC_API_BASE_URL: "http://localhost:8787", NODE_ENV: "production" }), null);
  assert.equal(publicApiBaseUrl({ PUBLIC_API_BASE_URL: "http://api.example.com" }), null);
});

test("anything that is not a bare origin is refused", () => {
  for (const v of [
    "api.example.com",
    "https://user:pw@api.example.com",
    "https://api.example.com/v1",
    "https://api.example.com/?x=1",
    "https://api.example.com/#f",
    "javascript:alert(1)",
  ]) {
    assert.equal(publicApiBaseUrl({ PUBLIC_API_BASE_URL: v }), null, v);
  }
});
