import test from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "./client";
import {
  evaluateSupplyChain,
  toSupplyChainEvaluateResult,
  type SupplyChainEvaluateRequest,
} from "./supplychain";

const DIGEST = "a1".repeat(32);
const SAMPLE_REQ: SupplyChainEvaluateRequest = {
  image_ref: `ghcr.io/example/app@sha256:${DIGEST}`,
  expected_sha256: DIGEST,
  statement: {
    _type: "https://in-toto.io/Statement/v1",
    subject: [{ name: "ghcr.io/example/app", digest: { sha256: DIGEST } }],
    predicateType: "https://slsa.dev/provenance/v1",
  },
};

const SAMPLE_RESP = {
  signature_evaluation: {
    Status: "SIGNED_VERIFIED",
    ImageRef: `ghcr.io/example/app@sha256:${DIGEST}`,
    Digest: DIGEST,
    Reasons: null,
  },
  policy_decision: {
    Verdict: "ALLOW",
    Reasons: ["builder allowed"],
  },
  disclosure: "Does not verify DSSE/cosign cryptographic signatures directly.",
};

test("parses valid supply chain evaluation response including disclosure", () => {
  const got = toSupplyChainEvaluateResult(SAMPLE_RESP);
  assert.deepEqual(got, {
    signatureEvaluation: {
      status: "SIGNED_VERIFIED",
      imageRef: `ghcr.io/example/app@sha256:${DIGEST}`,
      digest: DIGEST,
      reasons: [],
    },
    policyDecision: { verdict: "ALLOW", reasons: ["builder allowed"] },
    disclosure: SAMPLE_RESP.disclosure,
  });

  // signature_evaluation may be omitted/null when caller sent no image/signatures.
  const withoutSig = toSupplyChainEvaluateResult({
    signature_evaluation: null,
    policy_decision: { Verdict: "DENY", Reasons: ["missing provenance"] },
    disclosure: SAMPLE_RESP.disclosure,
  });
  assert.equal(withoutSig?.signatureEvaluation, null);
  assert.equal(withoutSig?.policyDecision.verdict, "DENY");
});

test("rejects malformed responses instead of treating them as ALLOW", () => {
  for (const bad of [
    null,
    [],
    {},
    { ...SAMPLE_RESP, disclosure: "" },
    { ...SAMPLE_RESP, policy_decision: null },
    { ...SAMPLE_RESP, policy_decision: { Verdict: "" } },
    { ...SAMPLE_RESP, policy_decision: { Verdict: "ALLOW", Reasons: [123] } },
    { ...SAMPLE_RESP, signature_evaluation: { Status: "OK" } },
  ]) {
    assert.equal(toSupplyChainEvaluateResult(bad), null, JSON.stringify(bad));
  }
});

test("evaluateSupplyChain handles 200, 400, 413, 401, and malformed 200 without leaking secrets", async () => {
  const prev = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(SAMPLE_RESP), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;
    const ok = await evaluateSupplyChain(SAMPLE_REQ);
    assert.equal(ok.policyDecision.verdict, "ALLOW");
    assert.equal(ok.disclosure, SAMPLE_RESP.disclosure);

    const secret = "tok_live_super_secret_value_should_never_leak";
    for (const [status, payload] of [
      [400, { error: "invalid_provenance", token: secret }],
      [413, { error: "payload_too_large", token: secret }],
      [401, { error: "authentication_required", token: secret }],
    ] as const) {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify(payload), { status })) as typeof fetch;
      await assert.rejects(
        () => evaluateSupplyChain(SAMPLE_REQ),
        (err: unknown) => {
          assert.ok(err instanceof ApiError);
          assert.equal(err.status, status);
          assert.doesNotMatch(err.message, new RegExp(secret));
          return true;
        },
      );
    }

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ policy_decision: {} }), { status: 200 })) as typeof fetch;
    await assert.rejects(() => evaluateSupplyChain(SAMPLE_REQ));
  } finally {
    globalThis.fetch = prev;
  }
});
