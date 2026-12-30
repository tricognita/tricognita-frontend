import test from "node:test";
import assert from "node:assert/strict";
import type { CloudAccount, Control } from "@/lib/domain";
import { ApiError } from "./client";
import { accountForResource, fetchFindings, mapControlFindings } from "./findings";

const control = { id: "TC-DATA-02", name: "Storage blocks public access", severity: "HIGH", exception: undefined } as unknown as Control;

test("AUD-20: API findings map to the UI's findings, with observed and expected (AUD-25)", () => {
  const [f] = mapControlFindings(
    [{
      id: "TC-DATA-02::res-1", controlId: "TC-DATA-02", controlName: "x", severity: "HIGH",
      resource: { id: "res-1", label: "tricoe2eweak" }, status: "FAIL",
      observed: "public access allowed", expected: "public access blocked",
      firstSeenAt: "2026-12-04T06:00:00Z", lastSeenAt: "2026-12-04T07:00:00Z",
    }],
    [control],
  );
  assert.equal(f.id, "TC-DATA-02::res-1");
  assert.equal(f.title, "Storage blocks public access: tricoe2eweak");
  assert.equal(f.status, "OPEN");
  assert.equal(f.observed, "public access allowed");
  assert.equal(f.expected, "public access blocked");
  assert.deepEqual(f.remediationSteps, [], "no fix steps are invented");
});

test("a control under exception keeps its findings as EXCEPTION", () => {
  const [f] = mapControlFindings([{ id: "a", controlId: "TC-DATA-02", resource: { id: "r" } }], [{ ...control, exception: { reason: "x" } } as unknown as Control]);
  assert.equal(f.status, "EXCEPTION");
});

test("API-supplied remediation text and https reference URL hydrate without fabricating steps or unsafe links", () => {
  const [withGuidance] = mapControlFindings(
    [{
      id: "f-guided",
      controlId: "TC-DATA-02",
      resource: { id: "r-1", label: "bucket-a" },
      remediation_text: "Enable S3 Block Public Access at the bucket level.",
      remediation_url: "https://docs.aws.amazon.com/AmazonS3/latest/userguide/access-control-block-public-access.html",
    }],
    [control],
  );
  assert.equal(withGuidance.remediationText, "Enable S3 Block Public Access at the bucket level.");
  assert.equal(
    withGuidance.remediationUrl,
    "https://docs.aws.amazon.com/AmazonS3/latest/userguide/access-control-block-public-access.html",
  );
  assert.deepEqual(withGuidance.remediationSteps, [{ order: 1, instruction: "Enable S3 Block Public Access at the bucket level." }]);

  const [unsafeLink] = mapControlFindings(
    [{ id: "f-unsafe", controlId: "TC-DATA-02", resource: { id: "r-2" }, remediation_url: "javascript:alert(1)" }],
    [control],
  );
  assert.equal(unsafeLink.remediationUrl, undefined, "non-https URLs are stripped");
});

test("AUD-25: the resource's account is found by its masked number, only when unambiguous", () => {
  const acct = (id: string, provider: string, masked: string) => ({ id, provider, accountIdMasked: masked }) as unknown as CloudAccount;
  const accounts = [acct("u1", "AZURE", "••••c26a"), acct("u2", "AWS", "••••c26a"), acct("u3", "AZURE", "••••9999")];
  assert.equal(accountForResource({ accountId: "•••• c26a", provider: "AZURE" }, accounts)?.id, "u1");
  assert.equal(accountForResource({ accountId: "•••• 0000", provider: "AZURE" }, accounts), undefined);
  assert.equal(accountForResource({ accountId: "•••• c26a", provider: "AZURE" }, [...accounts, acct("u4", "AZURE", "••••C26A")]), undefined, "two candidates: say nothing");
  assert.equal(accountForResource(undefined, accounts), undefined);
});

test("fetchFindings propagates 502 instead of falling back or returning an empty list", async () => {
  const prev = globalThis.fetch;
  try {
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url === "/api/findings/controls") return new Response(JSON.stringify({ error: "backend_unreachable" }), { status: 502 });
      return new Response(JSON.stringify({ error: "down" }), { status: 503 });
    }) as typeof fetch;

    await assert.rejects(
      () => fetchFindings(),
      (err: unknown) => err instanceof ApiError && err.status === 502,
    );
    assert.ok(!calls.some((u) => u.includes("/results")), "502 must not trigger per-control fallback");
  } finally {
    globalThis.fetch = prev;
  }
});

test("fetchFindings falls back on 404, excludes NOT_ASSESSED, and breaks firstSeenAt on non-FAIL history", async () => {
  const prev = globalThis.fetch;
  try {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/findings/controls") return new Response("{}", { status: 404 });
      if (url === "/api/controls") {
        return new Response(
          JSON.stringify({
            controls: [
              {
                id: "TC-DATA-02",
                name: "Storage blocks public access",
                category: "Data",
                severity: "HIGH",
                status: "FAIL",
                resourcesInScope: 2,
                resourcesFailing: 1,
                expectedState: "Block public access",
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === "/api/controls/TC-DATA-02/results") {
        return new Response(
          JSON.stringify({
            results: [
              { controlId: "TC-DATA-02", resourceId: "res-fail", status: "FAIL", checkedAt: "2026-12-20T00:00:00Z" },
              { controlId: "TC-DATA-02", resourceId: "res-na", status: "NOT_ASSESSED", checkedAt: "2026-12-20T00:00:00Z" },
            ],
            resources: [
              { id: "res-fail", label: "bucket-open", type: "S3Bucket", provider: "AWS", accountId: "•••• 0000", region: "us-east-1" },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === "/api/controls/TC-DATA-02/history") {
        return new Response(
          JSON.stringify({
            results: [
              { controlId: "TC-DATA-02", resourceId: "res-fail", status: "FAIL", checkedAt: "2026-12-20T00:00:00Z" },
              { controlId: "TC-DATA-02", resourceId: "res-fail", status: "FAIL", checkedAt: "2026-12-19T00:00:00Z" },
              { controlId: "TC-DATA-02", resourceId: "res-fail", status: "NOT_ASSESSED", checkedAt: "2026-12-18T00:00:00Z" },
              { controlId: "TC-DATA-02", resourceId: "res-fail", status: "FAIL", checkedAt: "2026-12-17T00:00:00Z" },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 500 });
    }) as typeof fetch;

    const got = await fetchFindings();
    assert.equal(got.length, 1);
    assert.equal(got[0].id, "TC-DATA-02::res-fail");
    assert.equal(got[0].firstSeenAt, "2026-12-19T00:00:00Z");
    assert.equal(got[0].lastSeenAt, "2026-12-20T00:00:00Z");
  } finally {
    globalThis.fetch = prev;
  }
});
