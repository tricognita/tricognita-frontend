"use client";

import { useEffect, useState } from "react";
import { Button, Card, HStack, VStack } from "@/lib/ui";
import {
  AWS_COMMON_REGIONS,
  buildAwsRegionsPayload,
  connectAccount,
  AWS_NOT_IN_BETA,
  awsConnectEnabled,
  defaultConnectProvider,
  fetchAwsTrust,
  describeAssessment,
  parseAwsRegionsInput,
  runAssessment,
  testConnection,
  visibleConnectProviders,
  type AssessmentSummary,
  type AwsTrust,
  type ConnectProvider,
} from "@/lib/api/cloud-onboarding";

/**
 * Connect a cloud account: AWS through a cross-account IAM role bound to the
 * platform ExternalId, Azure through a service principal with Reader.
 *
 * Each step reports what the backend actually said. A connection is saved first,
 * then tested against the real provider, then verified; a failed test is shown
 * with the provider's reason and the saved connection stays visible so it can be
 * fixed or disconnected. Nothing here says "connected" before a test passed.
 */

type Provider = ConnectProvider;
type Tier23Field = {
  key: string;
  label: string;
  hint?: string;
  secret?: boolean;
  multiline?: boolean;
  csvList?: boolean;
  placeholder?: string;
  required?: boolean;
};
type Tier23Spec = { label: string; hint: string; fields: Tier23Field[] };

const TIER23_SPECS: Record<Exclude<Provider, "aws" | "azure" | "gcp">, Tier23Spec> = {
  kubernetes: {
    label: "Kubernetes",
    hint: "Paste inline read-only kubeconfig YAML (bearer/cert auth; exec plugins and host paths are refused).",
    fields: [
      { key: "cluster_name", label: "Cluster name" },
      { key: "kubeconfig_content", label: "Kubeconfig YAML (inline)", multiline: true, secret: true, required: true },
    ],
  },
  oraclecloud: {
    label: "Oracle Cloud",
    hint: "Provide inline OCI API-key credentials for a read-only IAM user; key files and instance principals are disabled.",
    fields: [
      { key: "oci_tenancy", label: "Tenancy OCID", required: true },
      { key: "oci_user", label: "User OCID", required: true },
      { key: "oci_fingerprint", label: "Key fingerprint", required: true },
      { key: "oci_home_region", label: "Home region", placeholder: "ap-hyderabad-1", required: true },
      { key: "oci_key_content", label: "Private key (PEM)", multiline: true, secret: true, required: true },
    ],
  },
  alibabacloud: {
    label: "Alibaba Cloud",
    hint: "Provide a read-only RAM role ARN or paired read-only AccessKey credentials.",
    fields: [
      { key: "alibaba_role_arn", label: "RAM Role ARN (optional with keys)", placeholder: "acs:ram::1234567890123456:role/reader" },
      { key: "access_key_id", label: "AccessKey ID", secret: true },
      { key: "secret_access_key", label: "AccessKey Secret", secret: true },
    ],
  },
  openstack: {
    label: "OpenStack",
    hint: "Provide HTTPS Keystone credentials and project ID (metadata and private/loopback URLs are rejected).",
    fields: [
      { key: "openstack_auth_url", label: "Keystone HTTPS Auth URL", required: true },
      { key: "openstack_username", label: "Username", required: true },
      { key: "openstack_password", label: "Password", secret: true, required: true },
      { key: "openstack_project_id", label: "Project ID", required: true },
      { key: "openstack_region", label: "Region", required: true },
    ],
  },
  github: {
    label: "GitHub",
    hint: "Provide a read-only Personal Access Token (or OAuth token) plus comma-separated organizations or owner/repo targets.",
    fields: [
      { key: "github_personal_access_token", label: "Personal access token", secret: true, required: true },
      { key: "github_organizations", label: "Organizations (comma-separated, optional)", csvList: true },
      { key: "github_repositories", label: "Repositories owner/repo (comma-separated, optional)", csvList: true },
    ],
  },
  m365: {
    label: "Microsoft 365",
    hint: "Microsoft Graph read-only app service principal (interactive browser and cert-file modes are disabled).",
    fields: [
      { key: "azure_tenant_id", label: "Tenant ID (GUID)", required: true },
      { key: "azure_client_id", label: "Application (client) ID (GUID)", required: true },
      { key: "azure_client_secret", label: "Client secret", secret: true, required: true },
      { key: "m365_region", label: "Cloud region", placeholder: "M365Global | M365China | M365USGovernment" },
    ],
  },
  cloudflare: {
    label: "Cloudflare",
    hint: "Provide a scoped read-only Cloudflare API Token and optional account/zone filters.",
    fields: [
      { key: "cloudflare_api_token", label: "API token", secret: true, required: true },
      { key: "cloudflare_filter_accounts", label: "Account IDs (comma-separated, optional)", csvList: true },
      { key: "cloudflare_filter_zones", label: "Zone IDs (comma-separated, optional)", csvList: true },
    ],
  },
  okta: {
    label: "Okta",
    hint: "OAuth 2.0 Private-Key JWT on an Okta-managed domain (PEM or JSON JWK inline; file paths disabled).",
    fields: [
      { key: "okta_org_domain", label: "Org domain", placeholder: "dev-12345.okta.com", required: true },
      { key: "okta_client_id", label: "Client ID", required: true },
      { key: "okta_private_key", label: "Private key (PEM or JWK)", multiline: true, secret: true, required: true },
    ],
  },
  vercel: {
    label: "Vercel",
    hint: "Provide a read-only Vercel Bearer token and optional team ID/project filters.",
    fields: [
      { key: "vercel_api_token", label: "API token", secret: true, required: true },
      { key: "vercel_team_id", label: "Team ID or slug (optional)" },
      { key: "vercel_projects", label: "Projects (comma-separated, optional)", csvList: true },
    ],
  },
  googleworkspace: {
    label: "Google Workspace",
    hint: "Domain-wide delegation service_account JSON plus a Workspace admin email to impersonate.",
    fields: [
      { key: "googleworkspace_delegated_user", label: "Delegated admin email", required: true },
      { key: "googleworkspace_credentials", label: "Service account JSON", multiline: true, secret: true, required: true },
    ],
  },
};
type Step =
  | { kind: "idle" }
  | { kind: "working"; what: string }
  | { kind: "error"; message: string }
  | { kind: "tested"; ok: boolean; id: string; detail: string }
  | { kind: "verified"; summary: AssessmentSummary };

const INPUT =
  "rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-[var(--text-sm)] text-[var(--fg)] font-mono w-full";
const LABEL = "text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]";

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className={LABEL}>{label}</span>
      {children}
      {hint && <span className="text-[10px] text-[var(--fg-subtle)]">{hint}</span>}
    </label>
  );
}

const ROLE_ARN = /^arn:aws:iam::\d{12}:role\/[\w+=,.@/-]+$/;
const GUID = /^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$/;

export function ConnectAccountPanel({ onChanged, onClose }: { onChanged: () => void; onClose: () => void }) {
  const providers = visibleConnectProviders();
  const awsEnabled = awsConnectEnabled();
  const [provider, setProvider] = useState<Provider>(() => defaultConnectProvider(providers, awsEnabled));
  const [step, setStep] = useState<Step>({ kind: "idle" });

  // AWS
  const [trust, setTrust] = useState<AwsTrust | null>(null);
  const [trustError, setTrustError] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [roleArn, setRoleArn] = useState("");
  const [regionMode, setRegionMode] = useState<"all" | "selected">("all");
  const [selectedRegions, setSelectedRegions] = useState<string[]>(["ap-south-1", "me-central-1"]);
  const [customRegions, setCustomRegions] = useState("");
  const [showIacSnippets, setShowIacSnippets] = useState(false);
  // Azure
  const [tenantId, setTenantId] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [subscriptionId, setSubscriptionId] = useState("");
  // GCP
  const [gcpProjectId, setGcpProjectId] = useState("");
  const [gcpServiceAccountKey, setGcpServiceAccountKey] = useState("");
  // Tier 2 / Tier 3 declarative form state
  const [tierFields, setTierFields] = useState<Record<string, string>>({});
  const tierSpec = provider !== "aws" && provider !== "azure" && provider !== "gcp" ? TIER23_SPECS[provider] : null;

  useEffect(() => {
    if (provider !== "aws" || trust || trustError) return;
    let live = true;
    fetchAwsTrust()
      .then((t) => live && setTrust(t))
      .catch((e: unknown) => live && setTrustError(e instanceof Error ? e.message : String(e)));
    return () => {
      live = false;
    };
  }, [provider, trust, trustError]);

  const busy = step.kind === "working";
  const resolvedAwsRegions = buildAwsRegionsPayload(regionMode, selectedRegions, customRegions);
  const awsRegionsValid = regionMode === "all" || resolvedAwsRegions.length > 0;
  const awsValid = label.trim() !== "" && ROLE_ARN.test(roleArn.trim()) && awsRegionsValid;
  const azureValid =
    label.trim() !== "" &&
    GUID.test(tenantId.trim()) &&
    GUID.test(clientId.trim()) &&
    GUID.test(subscriptionId.trim()) &&
    clientSecret !== "";
  const gcpValid = label.trim() !== "" && gcpProjectId.trim() !== "" && gcpServiceAccountKey.trim() !== "";
  // An AWS role can only be assumed if Tricognita knows which identity the role must trust;
  // the notice above says connecting is disabled without it, so it must actually be.
  const tierValid =
    tierSpec !== null &&
    label.trim() !== "" &&
    tierSpec.fields.every((f) => !f.required || (tierFields[f.key] ?? "").trim() !== "");
  const canSubmit =
    !busy &&
    (provider === "aws"
      ? awsValid && !!trust?.platformPrincipalArn
      : provider === "azure"
        ? azureValid
        : provider === "gcp"
          ? gcpValid
          : tierValid);

  const trustPolicy = trust
    ? JSON.stringify(
        {
          Version: "2012-10-17",
          Statement: [
            {
              Effect: "Allow",
              Principal: { AWS: trust.platformPrincipalArn ?? "<unavailable: see the note above>" },
              Action: "sts:AssumeRole",
              Condition: { StringEquals: { "sts:ExternalId": trust.externalId } },
            },
          ],
        },
        null,
        2,
      )
    : "";

  async function submit() {
    setStep({ kind: "working", what: "Saving the connection" });
    let id: string;
    try {
      const accountMatch = /^arn:aws:iam::(\d{12}):/.exec(roleArn.trim());
      ({ id } =
        provider === "aws"
          ? await connectAccount({
              provider: "aws",
              label: label.trim(),
              role_arn: roleArn.trim(),
              account_id: accountMatch?.[1],
              regions: resolvedAwsRegions,
            })
          : provider === "azure"
            ? await connectAccount({
                provider: "azure",
                label: label.trim(),
                azure_tenant_id: tenantId.trim(),
                azure_client_id: clientId.trim(),
                azure_client_secret: clientSecret,
                azure_subscription_id: subscriptionId.trim(),
              })
            : provider === "gcp"
              ? await connectAccount({
                  provider: "gcp",
                  label: label.trim(),
                  gcp_project_id: gcpProjectId.trim(),
                  gcp_service_account_key: gcpServiceAccountKey.trim(),
                })
              : await connectAccount((() => {
                  const payload: Record<string, unknown> = { provider, label: label.trim() };
                  for (const f of TIER23_SPECS[provider].fields) {
                    const raw = tierFields[f.key] ?? "";
                    const val = f.secret && !f.multiline ? raw : raw.trim();
                    if (!val) continue;
                    payload[f.key] = f.csvList ? val.split(",").map((x) => x.trim()).filter(Boolean) : val;
                  }
                  return payload as Parameters<typeof connectAccount>[0];
                })()));
    } catch (e) {
      setStep({ kind: "error", message: e instanceof Error ? e.message : String(e) });
      return;
    }
    setClientSecret("");
    setGcpServiceAccountKey("");
    setTierFields({});
    onChanged();
    setStep({ kind: "working", what: "Testing the connection against the provider" });
    try {
      const t = await testConnection(id);
      setStep({
        kind: "tested",
        ok: t.ok,
        id,
        detail: t.ok && t.pendingVerification
          ? `${t.message ?? "Saved."} Start a scan to verify it.`
          : t.ok
          ? `Connected as ${t.identity ?? "the configured identity"}${t.accountId ? ` (${t.accountId})` : ""}.`
          : `Connection test failed: ${t.error ?? "no reason given"}`,
      });
      onChanged();
    } catch (e) {
      setStep({ kind: "error", message: `Saved, but the connection could not be tested: ${e instanceof Error ? e.message : String(e)}` });
    }
  }

  async function verify(id: string) {
    setStep({ kind: "working", what: "Verifying the account (this reads the account and can take up to a minute)" });
    try {
      const summary = await runAssessment(id);
      setStep({ kind: "verified", summary });
      onChanged();
    } catch (e) {
      setStep({ kind: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }

  return (
    <Card>
      <VStack gap="md">
        <HStack gap="sm" justify="between" align="center" className="flex-wrap">
          <span className="text-[var(--text-sm)] font-medium text-[var(--fg)]">Connect a cloud account</span>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Close
          </Button>
        </HStack>

        <HStack gap="xs" role="tablist" aria-label="Provider" className="flex-wrap">
          {providers.map((p) => (
            <Button
              key={p}
              role="tab"
              aria-selected={provider === p}
              variant={provider === p ? "secondary" : "ghost"}
              size="sm"
              disabled={busy || (p === "aws" && !awsEnabled)}
              onClick={() => {
                if (p === "aws" && !awsEnabled) return;
                setProvider(p);
                setStep({ kind: "idle" });
              }}
            >
              {p === "aws"
                ? awsEnabled
                  ? "Amazon Web Services"
                  : "AWS (unavailable in beta)"
                : p === "azure"
                  ? "Microsoft Azure"
                  : p === "gcp"
                    ? "Google Cloud"
                    : TIER23_SPECS[p].label}
            </Button>
          ))}
        </HStack>

        <Field label="Name" hint="Your own name for this account. It is how it appears everywhere in the product.">
          <input className={INPUT} value={label} onChange={(e) => setLabel(e.target.value)} autoComplete="off" />
        </Field>

        {provider === "aws" ? (
          <VStack gap="sm">
            <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
              Deploy the read-only cross-account IAM role <code>TricognitaAuditRole</code> (from{" "}
              <code>deploy/cloudformation/tricognita-client-role.yaml</code>, attaching AWS managed{" "}
              <code>SecurityAudit</code> and <code>ViewOnlyAccess</code>) with the trust policy below. Your tenant{" "}
              ExternalId prevents cross-tenant confusion.
            </p>
            {!trust && !trustError && (
              <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">Loading the trust details…</p>
            )}
            {trustError && (
              <p role="alert" className="text-[var(--text-xs)] text-[var(--fg)]">
                Could not load the trust details: {trustError}
              </p>
            )}
            {trust && trust.platformPrincipalError === AWS_NOT_IN_BETA && (
              <p role="alert" className="text-[var(--text-xs)] text-[var(--fg)]">
                Amazon Web Services is not enabled in this environment yet.
              </p>
            )}
            {trust && !trust.platformPrincipalArn && trust.platformPrincipalError !== AWS_NOT_IN_BETA && (
              <p role="alert" className="text-[var(--text-xs)] text-[var(--fg)]">
                Tricognita cannot currently determine the identity your role must trust
                ({trust.platformPrincipalError ?? "unknown"}). Connecting is disabled until it can: the trust
                policy below would not work.
              </p>
            )}
            {trust && trust.platformPrincipalError !== AWS_NOT_IN_BETA && (
              <>
                <pre
                  aria-label="Trust policy"
                  className="overflow-x-auto rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] p-2 text-[10px] text-[var(--fg)]"
                >
                  {trustPolicy}
                </pre>
                <div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setShowIacSnippets((v) => !v)}
                  >
                    {showIacSnippets ? "Hide CloudFormation / Terraform snippet" : "Show CloudFormation / Terraform snippet"}
                  </Button>
                  {showIacSnippets && (
                    <pre
                      aria-label="AWS role deployment snippet"
                      className="mt-2 overflow-x-auto rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] p-2 text-[10px] text-[var(--fg)]"
                    >{`# CloudFormation (deploy/cloudformation/tricognita-client-role.yaml)
aws cloudformation deploy \\
  --stack-name tricognita-audit-role \\
  --template-file deploy/cloudformation/tricognita-client-role.yaml \\
  --capabilities CAPABILITY_NAMED_IAM \\
  --parameter-overrides \\
    RoleName=TricognitaAuditRole \\
    PlatformPrincipalArn=${trust.platformPrincipalArn ?? "<PLATFORM_PRINCIPAL_ARN>"} \\
    ExternalId=${trust.externalId}

# Terraform equivalent
resource "aws_iam_role" "tricognita_audit" {
  name = "TricognitaAuditRole"
  assume_role_policy = jsonencode(${trustPolicy})
}
resource "aws_iam_role_policy_attachment" "security_audit" {
  role       = aws_iam_role.tricognita_audit.name
  policy_arn = "arn:aws:iam::aws:policy/SecurityAudit"
}
resource "aws_iam_role_policy_attachment" "view_only" {
  role       = aws_iam_role.tricognita_audit.name
  policy_arn = "arn:aws:iam::aws:policy/job-function/ViewOnlyAccess"
}`}</pre>
                  )}
                </div>
              </>
            )}
            <Field label="Role ARN" hint="arn:aws:iam::<12-digit account>:role/TricognitaAuditRole">
              <input className={INPUT} value={roleArn} onChange={(e) => setRoleArn(e.target.value)} autoComplete="off" spellCheck={false} />
            </Field>
            <div className="flex flex-col gap-1.5">
              <span className="text-[10px] uppercase tracking-wider text-[var(--fg-muted)]">Regions</span>
              <HStack gap="xs" className="flex-wrap">
                <Button
                  type="button"
                  size="sm"
                  variant={regionMode === "all" ? "secondary" : "ghost"}
                  onClick={() => setRegionMode("all")}
                  disabled={busy}
                >
                  All enabled regions
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={regionMode === "selected" ? "secondary" : "ghost"}
                  onClick={() => setRegionMode("selected")}
                  disabled={busy}
                >
                  Selected regions
                </Button>
              </HStack>
              {regionMode === "all" ? (
                <span className="text-[10px] text-[var(--fg-subtle)]">
                  Scans all enabled AWS regions in this account automatically (sends an empty region list).
                </span>
              ) : (
                <VStack gap="xs">
                  <div className="flex flex-wrap gap-1.5">
                    {AWS_COMMON_REGIONS.map((r) => {
                      const active = selectedRegions.includes(r.code);
                      return (
                        <button
                          key={r.code}
                          type="button"
                          onClick={() =>
                            setSelectedRegions((prev) =>
                              prev.includes(r.code) ? prev.filter((x) => x !== r.code) : [...prev, r.code],
                            )
                          }
                          className={`rounded-[var(--radius)] border px-2 py-1 text-[10px] transition-colors ${
                            active
                              ? "border-[var(--accent)] bg-[var(--surface-2)] text-[var(--fg)]"
                              : "border-[var(--border)] bg-[var(--bg)] text-[var(--fg-muted)]"
                          }`}
                        >
                          {r.label}
                        </button>
                      );
                    })}
                  </div>
                  <Field
                    label="Additional regions (comma-separated, optional)"
                    hint={`Active selection: ${parseAwsRegionsInput(selectedRegions, customRegions).join(", ") || "select at least one region"}`}
                  >
                    <input
                      className={INPUT}
                      value={customRegions}
                      onChange={(e) => setCustomRegions(e.target.value)}
                      placeholder="e.g. ap-southeast-2, eu-north-1"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </Field>
                </VStack>
              )}
            </div>
          </VStack>
        ) : provider === "azure" ? (
          <VStack gap="sm">
            <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
              Create a service principal with the built-in <code>Reader</code> role on the subscription and enter
              its details. The secret is encrypted when stored and is never shown again.
            </p>
            <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
              Reader is enough to check how your resources are configured. Two kinds of control need more, and show as
              Not assessed (never Passing) until it is granted: Key Vault key checks need a list-keys access policy on
              the vault (or Key Vault Reader on a vault that uses Azure RBAC), and the Microsoft Entra identity checks
              need Microsoft Graph read permissions with administrator consent.
            </p>
            <Field label="Directory (tenant) ID">
              <input className={INPUT} value={tenantId} onChange={(e) => setTenantId(e.target.value)} autoComplete="off" spellCheck={false} />
            </Field>
            <Field label="Application (client) ID">
              <input className={INPUT} value={clientId} onChange={(e) => setClientId(e.target.value)} autoComplete="off" spellCheck={false} />
            </Field>
            <Field label="Client secret">
              <input
                className={INPUT}
                type="password"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                autoComplete="new-password"
                spellCheck={false}
              />
            </Field>
            <Field label="Subscription ID">
              <input className={INPUT} value={subscriptionId} onChange={(e) => setSubscriptionId(e.target.value)} autoComplete="off" spellCheck={false} />
            </Field>
          </VStack>
        ) : provider === "gcp" ? (
          <VStack gap="sm">
            <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
              Create a read-only service account with <code>roles/cloudasset.viewer</code>,{" "}
              <code>roles/iam.securityReviewer</code>, <code>roles/browser</code>, and{" "}
              <code>roles/serviceusage.serviceUsageConsumer</code> on the target project and paste its{" "}
              <code>service_account</code> JSON key. External/impersonated/executable credential blobs are refused, and
              the private key is sealed at rest under your organisation key.
            </p>
            <Field label="Project ID">
              <input
                className={INPUT}
                value={gcpProjectId}
                onChange={(e) => setGcpProjectId(e.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
            <Field label="Service account key (JSON)" hint="Must be type service_account.">
              <textarea
                className={`${INPUT} min-h-24`}
                value={gcpServiceAccountKey}
                onChange={(e) => setGcpServiceAccountKey(e.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
          </VStack>
        ) : (
          <VStack gap="sm">
            <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">{tierSpec?.hint}</p>
            {tierSpec?.fields.map((f) => (
              <Field key={f.key} label={f.label} hint={f.hint}>
                {f.multiline ? (
                  <textarea
                    className={`${INPUT} min-h-24`}
                    value={tierFields[f.key] ?? ""}
                    onChange={(e) => setTierFields((prev) => ({ ...prev, [f.key]: e.target.value }))}
                    placeholder={f.placeholder}
                    autoComplete="off"
                    spellCheck={false}
                  />
                ) : (
                  <input
                    className={INPUT}
                    type={f.secret ? "password" : "text"}
                    value={tierFields[f.key] ?? ""}
                    onChange={(e) => setTierFields((prev) => ({ ...prev, [f.key]: e.target.value }))}
                    placeholder={f.placeholder}
                    autoComplete={f.secret ? "new-password" : "off"}
                    spellCheck={false}
                  />
                )}
              </Field>
            ))}
          </VStack>
        )}

        <HStack gap="sm" align="center" className="flex-wrap">
          <Button size="sm" disabled={!canSubmit} onClick={() => void submit()}>
            Save and test connection
          </Button>
          {step.kind === "tested" && step.ok && (
            <Button size="sm" variant="secondary" onClick={() => void verify(step.id)}>
              Verify this account now
            </Button>
          )}
        </HStack>

        <div aria-live="polite" className="text-[var(--text-sm)]">
          {step.kind === "working" && <p className="text-[var(--fg-muted)]">{step.what}…</p>}
          {step.kind === "error" && (
            <p role="alert" className="text-[var(--fg)]">
              {step.message}
            </p>
          )}
          {step.kind === "tested" && (
            <p role={step.ok ? "status" : "alert"} className="text-[var(--fg)]">
              {step.ok ? "Connection test passed. " : "Connection test failed. "}
              {step.detail}
              {!step.ok && " The connection is saved but not usable; fix the role or disconnect it below."}
            </p>
          )}
          {step.kind === "verified" && (
            <p role="status" className="text-[var(--fg)]">
              {describeAssessment(step.summary).text}
            </p>
          )}
        </div>
      </VStack>
    </Card>
  );
}
