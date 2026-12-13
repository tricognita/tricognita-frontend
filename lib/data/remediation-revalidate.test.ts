import { test } from "node:test";
import assert from "node:assert/strict";

import { revalidateAfterRemediation } from "./hooks";

// The keys the hooks actually cache under (lib/data/hooks.ts). A decision on a fix must refresh every one of them.
const CACHED = [
  "remediations",
  "controls",
  "control:TC-DATA-02",
  "control-results:TC-DATA-02",
  "control-history:TC-DATA-02",
  "remediation-offers:TC-DATA-02",
  "verification-runs",
  "evidence",
  "assurance-record",
  "drift",
  "resources",
];

async function refreshed(): Promise<Set<string>> {
  const hit = new Set<string>();
  const mutate = (async (key: unknown) => {
    for (const k of CACHED) {
      if (typeof key === "function" ? (key as (k: string) => boolean)(k) : key === k) hit.add(k);
    }
  }) as unknown as Parameters<typeof revalidateAfterRemediation>[0];
  await revalidateAfterRemediation(mutate);
  return hit;
}

test("approve/reject/apply refreshes every per-control key, not only the bare family name", async () => {
  const hit = await refreshed();
  for (const k of CACHED) assert.ok(hit.has(k), `${k} was not revalidated`);
});

test("family matchers do not reach unrelated keys", async () => {
  const seen: Array<(k: string) => boolean> = [];
  const mutate = (async (key: unknown) => {
    if (typeof key === "function") seen.push(key as (k: string) => boolean);
  }) as unknown as Parameters<typeof revalidateAfterRemediation>[0];
  await revalidateAfterRemediation(mutate);
  for (const unrelated of ["users", "audit-events:{}", "cloud-accounts", "reports"]) {
    assert.ok(!seen.some((m) => m(unrelated)), `${unrelated} matched a remediation family`);
  }
});
