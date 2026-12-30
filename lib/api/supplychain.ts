import { ApiError, apiPost } from "./client";

/**
 * Supply-chain provenance & signature policy evaluation (POST /api/supplychain/evaluate).
 * Evaluates caller-supplied in-toto/SLSA metadata and pre-verified signature descriptors;
 * the backend disclosure clarifies that cryptographic DSSE/cosign verification is not performed here.
 */
export interface SupplyChainEvaluateRequest {
  image_ref?: string;
  expected_sha256: string;
  statement: Record<string, unknown>;
  deploy_policy?: {
    AllowedBuilders?: string[];
    AllowedBuildTypes?: string[];
    RequiredPredicateTypes?: string[];
    RequireDigestMatch?: boolean;
  };
  signatures?: Array<{
    Digest: string;
    SignerIdentity: string;
    OIDCIssuer: string;
    CryptoVerified: boolean;
  }>;
  trust_policy?: {
    AllowedSignerIdentities?: string[];
    AllowedOIDCIssuers?: string[];
  };
}

export interface SignatureEvaluation {
  status: string;
  imageRef: string;
  digest: string;
  reasons: string[];
}

export interface PolicyDecision {
  verdict: string;
  reasons: string[];
}

export interface SupplyChainEvaluateResult {
  signatureEvaluation: SignatureEvaluation | null;
  policyDecision: PolicyDecision;
  disclosure: string;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const toStringList = (v: unknown): string[] | null => {
  if (v === null || v === undefined) return [];
  if (!Array.isArray(v) || !v.every(isStr)) return null;
  return v;
};

/** null when the answer is not the agreed shape: an unreadable decision is never treated as ALLOW. */
export function toSupplyChainEvaluateResult(body: unknown): SupplyChainEvaluateResult | null {
  if (!isObj(body)) return null;
  const { signature_evaluation: rawSig, policy_decision: rawPolicy, disclosure } = body;
  if (!isStr(disclosure) || !disclosure.trim()) return null;
  if (!isObj(rawPolicy) || !isStr(rawPolicy.Verdict) || !rawPolicy.Verdict.trim()) return null;
  const policyReasons = toStringList(rawPolicy.Reasons);
  if (policyReasons === null) return null;

  let signatureEvaluation: SignatureEvaluation | null = null;
  if (rawSig !== null && rawSig !== undefined) {
    if (!isObj(rawSig) || !isStr(rawSig.Status) || !isStr(rawSig.ImageRef) || !isStr(rawSig.Digest)) {
      return null;
    }
    const sigReasons = toStringList(rawSig.Reasons);
    if (sigReasons === null) return null;
    signatureEvaluation = {
      status: rawSig.Status,
      imageRef: rawSig.ImageRef,
      digest: rawSig.Digest,
      reasons: sigReasons,
    };
  }

  return {
    signatureEvaluation,
    policyDecision: { verdict: rawPolicy.Verdict, reasons: policyReasons },
    disclosure,
  };
}

export async function evaluateSupplyChain(
  req: SupplyChainEvaluateRequest,
): Promise<SupplyChainEvaluateResult> {
  const body = await apiPost<unknown>(
    "/api/supplychain/evaluate",
    "evaluate supply chain provenance",
    req,
  );
  const parsed = toSupplyChainEvaluateResult(body);
  if (!parsed) {
    throw new ApiError(502, "supply chain evaluation could not be loaded: the answer could not be read");
  }
  return parsed;
}
