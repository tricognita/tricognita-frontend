import test from "node:test";
import assert from "node:assert/strict";
import type { CloudAccount, Control } from "@/lib/domain";
import { accountForResource, mapControlFindings } from "./findings";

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
