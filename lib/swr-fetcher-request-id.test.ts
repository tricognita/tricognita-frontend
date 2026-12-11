/**
 * newRequestId() is a log-correlation id. It must always be 12 hex characters, must not use Math.random
 * (CodeQL js/insecure-randomness), and must keep working when crypto.randomUUID or all of Web Crypto is missing.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { newRequestId } from "./swr-fetcher";

const HEX12 = /^[0-9a-f]{12}$/;

function withCrypto<T>(value: unknown, fn: () => T): T {
  const original = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", { value, configurable: true, writable: true });
  try {
    return fn();
  } finally {
    if (original) Object.defineProperty(globalThis, "crypto", original);
    else delete (globalThis as { crypto?: unknown }).crypto;
  }
}

function distinct(n: number): number {
  const seen = new Set<string>();
  for (let i = 0; i < n; i++) seen.add(newRequestId());
  return seen.size;
}

test("with Web Crypto available the id is 12 hex characters and does not collide", () => {
  assert.match(newRequestId(), HEX12);
  assert.equal(distinct(5000), 5000);
});

test("without crypto.randomUUID it falls back to crypto.getRandomValues", () => {
  const real = globalThis.crypto;
  const noUuid = { getRandomValues: (a: Uint8Array) => real.getRandomValues(a) };
  withCrypto(noUuid, () => {
    assert.match(newRequestId(), HEX12);
    assert.equal(distinct(5000), 5000);
  });
});

test("without any Web Crypto it still returns a unique 12-hex id", () => {
  withCrypto(undefined, () => {
    for (let i = 0; i < 50; i++) assert.match(newRequestId(), HEX12);
    assert.equal(distinct(5000), 5000);
  });
});

test("the module does not use Math.random", () => {
  const src = readFileSync(join(process.cwd(), "lib", "swr-fetcher.ts"), "utf8");
  assert.ok(!/Math\.random\s*\(/.test(src), "lib/swr-fetcher.ts must not call Math.random");
});
