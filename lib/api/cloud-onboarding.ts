import { NotImplementedError } from "@/lib/data/types";
import { PROVIDER_READINESS, type CloudProvider, type ProviderReadiness } from "@/lib/domain";
import { ApiError, apiDelete, apiGet, apiPost } from "./client";

/**
 * Cloud account connection: the browser's only path to the Go API's credential and
 * assessment endpoints (through the BFF). Nothing here returns a result the backend
 * did not give; every failure throws so the screen can say what happened.
 */

export interface AwsTrust {
  externalId: string;
  /** The principal a customer role must trust. null when the API cannot determine its own identity. */
  platformPrincipalArn: string | null;
  platformPrincipalError?: string;
}

/** The API's reason when AWS is switched off for the beta (ENABLE_AWS_PROVIDER unset). */
export const AWS_NOT_IN_BETA = "provider_not_enabled_in_beta";

export async function fetchAwsTrust(): Promise<AwsTrust> {
  let b: { external_id: string; platform_principal_arn?: string | null; platform_principal_error?: string };
  try {
    b = await apiGet<typeof b>("/api/credentials/aws/external-id", "the AWS trust details");
  } catch (e) {
    // The whole AWS path answers 403 with this reason while AWS is excluded from the beta. That is a stated
    // product state, not an authorisation failure: say so instead of "not authorised".
    if (e instanceof ApiError && e.status === 403 && e.code === AWS_NOT_IN_BETA) {
      return { externalId: "", platformPrincipalArn: null, platformPrincipalError: AWS_NOT_IN_BETA };
    }
    throw e;
  }
  return {
    externalId: b.external_id,
    platformPrincipalArn: b.platform_principal_arn ?? null,
    platformPrincipalError: b.platform_principal_error,
  };
}

export interface ConnectAws {
  provider: "aws";
  label: string;
  role_arn: string;
  account_id?: string;
  regions: string[];
}
export interface ConnectAzure {
  provider: "azure";
  label: string;
  azure_tenant_id: string;
  azure_client_id: string;
  azure_client_secret: string;
  azure_subscription_id: string;
}
export interface ConnectGcp {
  provider: "gcp";
  label: string;
  gcp_project_id: string;
  gcp_service_account_key: string;
}

export type Tier2Provider = "kubernetes" | "oraclecloud" | "alibabacloud" | "openstack";
export type Tier3Provider = "github" | "m365" | "cloudflare" | "okta" | "vercel" | "googleworkspace";
export type ConnectProvider = "aws" | "azure" | "gcp" | Tier2Provider | Tier3Provider;

export const BETA_CONNECT_PROVIDERS: readonly ConnectProvider[] = ["aws", "azure"];
export const TIER2_CONNECT_PROVIDERS: readonly Tier2Provider[] = ["kubernetes", "oraclecloud", "alibabacloud", "openstack"];
export const TIER3_CONNECT_PROVIDERS: readonly Tier3Provider[] = ["github", "m365", "cloudflare", "okta", "vercel", "googleworkspace"];

/**
 * Whether the Connect form offers AWS. Mirrors the API's ENABLE_AWS_PROVIDER on the same environment (set on
 * staging only); the API still refuses AWS on its own when its flag is off, so this only un-hides the tab.
 */
export function awsConnectEnabled(flag = process.env.NEXT_PUBLIC_ENABLE_AWS_PROVIDER === "true"): boolean {
  return flag;
}

/**
 * Derive initial Connect tab from runtime provider enablement & capability readiness
 * (AWS first when supported and enabled, falling back cleanly when paused).
 */
export function defaultConnectProvider(
  providers: readonly ConnectProvider[] = visibleConnectProviders(),
  awsEnabled = awsConnectEnabled(),
  readiness: Partial<Record<CloudProvider, ProviderReadiness>> = PROVIDER_READINESS,
): ConnectProvider {
  const isAvailable = (p: ConnectProvider) => (p === "aws" ? awsEnabled : true);
  const rank = (p: ConnectProvider): number => {
    const state = readiness[p.toUpperCase() as CloudProvider];
    if (state === "SUPPORTED") return 0;
    if (state === "IN_VALIDATION") return 1;
    return 2;
  };
  const usable = providers.filter(isAvailable);
  if (usable.length === 0) return providers[0] ?? "aws";
  return [...usable].sort((a, b) => rank(a) - rank(b))[0]!;
}

export const AWS_COMMON_REGIONS = [
  { code: "ap-south-1", label: "Mumbai (ap-south-1)" },
  { code: "ap-south-2", label: "Hyderabad (ap-south-2)" },
  { code: "me-central-1", label: "UAE (me-central-1)" },
  { code: "me-south-1", label: "Bahrain (me-south-1)" },
  { code: "us-east-1", label: "N. Virginia (us-east-1)" },
  { code: "us-west-2", label: "Oregon (us-west-2)" },
  { code: "eu-west-1", label: "Ireland (eu-west-1)" },
  { code: "eu-central-1", label: "Frankfurt (eu-central-1)" },
  { code: "ap-southeast-1", label: "Singapore (ap-southeast-1)" },
  { code: "ap-northeast-1", label: "Tokyo (ap-northeast-1)" },
] as const;

export function parseAwsRegionsInput(selected: readonly string[], customCsv: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...selected, ...customCsv.split(/[,\s]+/)]) {
    const clean = raw.trim().toLowerCase();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function buildAwsRegionsPayload(
  mode: "all" | "selected",
  selected: readonly string[],
  customCsv = "",
): string[] {
  if (mode === "all") return [];
  return parseAwsRegionsInput(selected, customCsv);
}

const SERVICE_HINTS: Record<string, string> = {
  aws: "All supported AWS services (e.g. iam, s3, ec2)",
  azure: "All supported Azure services (e.g. entra, storage, keyvault)",
  gcp: "All supported Google Cloud services (e.g. iam, storage, compute)",
  kubernetes: "All supported cluster resources (e.g. rbac, apiserver, pods)",
};

export function servicePlaceholderForProvider(provider?: string): string {
  const key = provider?.trim().toLowerCase();
  if (!key) return "All supported services for the selected account";
  return SERVICE_HINTS[key] ?? "All supported services for this provider";
}

export type CapabilityStateLabel =
  | "Supported"
  | "Partially supported"
  | "Permission required"
  | "Unsupported"
  | "Temporarily unavailable"
  | "Not assessed";

export function resolveScanCapabilityState(input: {
  enginesUnavailable?: boolean;
  providerStatus?: "available" | "beta" | "not_validated" | "unknown";
  accountConnection?: string;
  providerSupportedByEngine?: boolean;
}): CapabilityStateLabel {
  if (input.enginesUnavailable) return "Temporarily unavailable";
  if (input.providerSupportedByEngine === false) return "Unsupported";
  if (
    input.accountConnection === "PERMISSION_FAILURE" ||
    input.accountConnection === "PERMISSION_PARTIAL"
  ) {
    return "Permission required";
  }
  switch (input.providerStatus) {
    case "available":
      return "Supported";
    case "beta":
      return "Partially supported";
    case "not_validated":
    case "unknown":
      return "Not assessed";
    default:
      return "Not assessed";
  }
}

export function visibleConnectProviders(
  tier2 = process.env.NEXT_PUBLIC_ENABLE_TIER2_PROVIDERS === "true",
  tier3 = process.env.NEXT_PUBLIC_ENABLE_TIER3_PROVIDERS === "true",
  gcp = process.env.NEXT_PUBLIC_ENABLE_GCP === "true",
): ConnectProvider[] {
  // GCP is outside the pilot scope (AWS and Azure): off unless its own flag or the tier-2 flag is set.
  return [
    ...BETA_CONNECT_PROVIDERS,
    ...(gcp || tier2 ? (["gcp"] as const) : []),
    ...(tier2 ? TIER2_CONNECT_PROVIDERS : []),
    ...(tier3 ? TIER3_CONNECT_PROVIDERS : []),
  ];
}

export interface ConnectTier23 {
  provider: Tier2Provider | Tier3Provider;
  label: string;
  [field: string]: string | string[] | undefined;
}

export async function connectAccount(input: ConnectAws | ConnectAzure | ConnectGcp | ConnectTier23): Promise<{ id: string }> {
  const b = await apiPost<{ id: string }>("/api/credentials", "connect this account", input);
  return { id: b.id };
}

export interface ConnectionTest {
  ok: boolean;
  /** The provider's own reason when ok is false. */
  error?: string;
  accountId?: string;
  identity?: string;
  /** Saved, but only the first scan can verify it (hosted AWS role). Not a success claim. */
  pendingVerification?: boolean;
  message?: string;
}

export async function testConnection(id: string): Promise<ConnectionTest> {
  const b = await apiPost<{ ok: boolean; error?: string; account_id?: string; identity?: string; pending_verification?: boolean; message?: string }>(
    `/api/credentials/test/${encodeURIComponent(id)}`,
    "test this connection",
  );
  return { ok: b.ok, error: b.error, accountId: b.account_id, identity: b.identity, pendingVerification: b.pending_verification === true, message: b.message };
}

export interface AssessmentSummary {
  runId: string;
  state: string;
  accountLabel: string;
  provider: string;
  resourcesDiscovered: number;
  controlsEvaluated: number;
  passed: number;
  failed: number;
  drifted: number;
  notAssessed: number;
  discoveryWarning?: string;
  failureReason?: string;
}

function toSummary(b: Record<string, unknown>): AssessmentSummary {
  const n = (k: string) => (typeof b[k] === "number" ? (b[k] as number) : 0);
  const s = (k: string) => (typeof b[k] === "string" ? (b[k] as string) : "");
  return {
    runId: s("run_id"),
    state: s("state"),
    accountLabel: s("account_label"),
    provider: s("provider"),
    resourcesDiscovered: n("resources_discovered"),
    controlsEvaluated: n("controls_evaluated"),
    passed: n("passed"),
    failed: n("failed"),
    drifted: n("drifted"),
    notAssessed: n("not_assessed"),
    discoveryWarning: s("discovery_warning") || undefined,
    failureReason: s("failure_reason") || undefined,
  };
}

/** How long the screen keeps asking before it says the run is still going. The API's own limit is 10 minutes. */
export const ASSESSMENT_POLL_LIMIT_MS = 11 * 60_000;
export const ASSESSMENT_POLL_INTERVAL_MS = 3_000;

/**
 * State "RUNNING" means the screen stopped waiting while the API may still be working; it is never a result.
 * State "UNKNOWN" means the job's status could not be read any more (for example the API restarted); the run
 * history is then the place to look. Neither is ever shown as verified.
 */
export async function runAssessment(
  cloudAccountId: string,
  opts: { sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): Promise<AssessmentSummary> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  // AUD-22: ask for a job id at once instead of holding the request open for the whole run.
  const b = await apiPost<Record<string, unknown>>("/api/assessments", "verify this account", {
    cloud_account_id: cloudAccountId,
    async: true,
  });
  // An API without async support still answers with the finished summary.
  if (typeof b.run_id === "string" || typeof b.job_id !== "string") return toSummary(b);

  const jobId = b.job_id;
  const deadline = now() + ASSESSMENT_POLL_LIMIT_MS;
  const pending = (state: string, reason: string): AssessmentSummary => ({
    ...toSummary({}),
    state,
    failureReason: reason,
  });
  while (now() < deadline) {
    await sleep(ASSESSMENT_POLL_INTERVAL_MS);
    let job: Record<string, unknown>;
    try {
      job = await apiGet<Record<string, unknown>>(`/api/assessments/jobs/${encodeURIComponent(jobId)}`, "check the verification");
    } catch (e) {
      // apiGet turns a 404 into NotImplementedError: here it means the API no longer knows the job.
      if (e instanceof NotImplementedError || (e instanceof ApiError && e.status === 404)) {
        return pending("UNKNOWN", "the verification's progress could no longer be read; check Verification runs for its result");
      }
      // A transient failure (timeout, 502, 503) while the run continues is not a failed run: keep asking.
      if (e instanceof ApiError && (e.status === 0 || e.status >= 500)) continue;
      throw e;
    }
    if (job.state === "RUNNING") continue;
    if (job.state === "DONE" && job.summary && typeof job.summary === "object") {
      return toSummary(job.summary as Record<string, unknown>);
    }
    const msg = typeof job.error === "string" && job.error ? job.error : "the assessment could not be completed";
    return pending("FAILED", msg);
  }
  return pending("RUNNING", "the verification is still running; its result will appear in Verification runs");
}

export async function disconnectAccount(id: string): Promise<void> {
  await apiDelete("/api/credentials", "disconnect this account", { id });
}

export type AssessmentTone = "ok" | "pending" | "failed";

/** One place that turns a summary into what the customer reads. "pending" is neither success nor failure. */
export function describeAssessment(r: AssessmentSummary): { tone: AssessmentTone; text: string } {
  if (r.state === "VERIFIED") {
    return {
      tone: "ok",
      text: `Verified: ${r.controlsEvaluated} controls evaluated across ${r.resourcesDiscovered} resources (${r.passed} passing, ${r.failed} failing, ${r.drifted} drifted, ${r.notAssessed} not assessed).${r.discoveryWarning ? " Note: " + r.discoveryWarning : ""}`,
    };
  }
  if (r.state === "RUNNING" || r.state === "UNKNOWN") {
    return { tone: "pending", text: `Not finished yet: ${r.failureReason ?? "the verification is still running"}.` };
  }
  return { tone: "failed", text: `The verification did not complete: ${r.failureReason ?? "no reason given"}.` };
}
