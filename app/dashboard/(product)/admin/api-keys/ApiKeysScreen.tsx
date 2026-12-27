"use client";

import { useState } from "react";
import useSWR from "swr";
import {
  AuthorizingState,
  Badge,
  Button,
  Card,
  ConfirmDangerous,
  DateTime,
  EmptyState,
  HStack,
  NotAuthorizedState,
  Section,
  Skeleton,
  VStack,
} from "@/lib/ui";
import type { Query } from "@/lib/data";
import { isNotImplemented } from "@/lib/data/types";
import {
  apiKeyStatus,
  createApiKey,
  fetchApiKeys,
  revokeApiKey,
  type ApiKeyRow,
  type ApiKeyScope,
} from "@/lib/api/admin";
import {
  API_KEY_POLICY_PATH,
  allowedExpiryOptions,
  apiKeyCreateErrorText,
  defaultExpiryDays,
  fetchApiKeyPolicy,
  type ApiKeyPolicy,
  type ApiKeyRotationResult,
} from "@/lib/api/api-keys";
import { isAbortError } from "@/lib/api/client";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";
import { QueryBoundary } from "../QueryBoundary";
import { ApiKeyPolicySection } from "./ApiKeyPolicySection";
import { ConnectMcpSection } from "./ConnectMcpSection";
import { RotateKeyModal } from "./RotateKeyModal";

/**
 * API keys: access for your own systems and AI assistants.
 *
 * A key belongs to this organisation. The scopes below are the whole of what it can do. Every scope only reads, except
 * scan:write, which sends in results and starts scans; it can call only the /api/v1 endpoints listed on this page. The full value is shown once, here, when the key is
 * created or rotated. Tricognita keeps only a one-way hash, so nobody (including us) can show it again.
 */

const SCOPES: Array<{ id: ApiKeyScope; label: string; allows: string }> = [
  { id: "scan:read", label: "Read assurance data", allows: "controls, findings, verification runs, cloud accounts, drift and MCP tools" },
  { id: "audit:read", label: "Read the audit record", allows: "audit trail events and reports" },
  { id: "alert:read", label: "Read alerts", allows: "open and resolved alerts" },
  { id: "scan:write", label: "Send results and start scans", allows: "Kubernetes cluster reports, code uploads and starting a scan. It cannot read anything" },
];

const ENDPOINTS: Array<[string, ApiKeyScope, string]> = [
  ["/api/v1/controls", "scan:read", "Controls and their current state"],
  ["/api/v1/findings/controls", "scan:read", "Findings from control checks"],
  ["/api/v1/verification-runs", "scan:read", "Verification runs"],
  ["/api/v1/cloud-accounts", "scan:read", "Connected cloud accounts"],
  ["/api/v1/drift", "scan:read", "Change since the previous run"],
  ["/api/v1/alerts", "alert:read", "Alerts (filters: since, cursor, limit)"],
  ["/api/v1/audit/events", "audit:read", "Audit trail (filters: actor, action, from, to)"],
  ["/api/v1/reports", "audit:read", "Generated reports"],
  ["/api/v1/evidence", "audit:read", "Signed evidence records"],
  ["/api/v1/mcp", "scan:read", "Read-only tools for AI assistants (Model Context Protocol)"],
  ["/api/v1/k8s/audit", "scan:write", "Send in a Kubernetes cluster report"],
  ["/api/v1/scans", "scan:write", "Start a scan"],
];

const INPUT =
  "rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-[var(--text-sm)] text-[var(--fg)] w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]";
const LABEL = "text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]";

interface IssuedState {
  kind: "created" | "rotated";
  name: string;
  secret: string;
  oldExpiresAt?: string;
  graceHours?: number;
  policyCapped?: boolean;
}

function toQuery<T>(swr: {
  data: T | undefined;
  error: unknown;
  isLoading: boolean;
  mutate: () => Promise<unknown>;
}): Query<T> {
  return {
    data: swr.data,
    isLoading: swr.isLoading,
    error:
      swr.error && !isNotImplemented(swr.error) && !isAbortError(swr.error)
        ? (swr.error instanceof Error ? swr.error : new Error(String(swr.error)))
        : undefined,
    unavailable: isNotImplemented(swr.error),
    refresh: () => {
      void swr.mutate();
    },
  };
}

function KeyRow({
  k,
  replacedUntil,
  mfaVerified,
  onRotate,
  onChanged,
}: {
  k: ApiKeyRow;
  replacedUntil?: string;
  mfaVerified: boolean;
  onRotate: (key: ApiKeyRow) => void;
  onChanged: () => void | Promise<unknown>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const status = apiKeyStatus(k);
  const [now] = useState(() => Date.now());
  const isReplaced = replacedUntil !== undefined;
  const replacedActive = isReplaced && Date.parse(replacedUntil) > now;
  const canRotate = !isReplaced && status !== "expired";

  return (
    <Card>
      <VStack gap="sm">
        <HStack className="flex-wrap justify-between gap-2">
          <div className="min-w-0">
            <p className="text-[var(--text-sm)] text-[var(--fg)] break-words">{k.name}</p>
            <p className="text-[var(--text-xs)] text-[var(--fg-muted)] break-all">
              <code>{k.prefix}…</code>
            </p>
          </div>
          <HStack className="flex-wrap gap-2">
            {isReplaced ? (
              replacedActive ? (
                <Badge intent="warning">Replaced</Badge>
              ) : (
                <Badge intent="danger">Expired, no longer works</Badge>
              )
            ) : (
              <>
                {status === "active" && <Badge intent="success">Active</Badge>}
                {status === "expiring" && <Badge intent="warning">Expires soon</Badge>}
                {status === "expired" && <Badge intent="danger">Expired, no longer works</Badge>}
              </>
            )}
            {canRotate && (
              <Button
                variant="secondary"
                size="sm"
                disabled={!mfaVerified}
                aria-label={`Rotate ${k.name}`}
                onClick={() => onRotate(k)}
              >
                Rotate
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              aria-label={`Revoke ${k.name}`}
              onClick={() => setConfirming(true)}
            >
              Revoke
            </Button>
          </HStack>
        </HStack>
        {isReplaced && (
          <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
            {replacedActive ? (
              <>
                Replaced, works until <DateTime value={replacedUntil} />.
              </>
            ) : (
              <>
                Replaced, no longer works (ended <DateTime value={replacedUntil} />).
              </>
            )}
          </p>
        )}
        <dl className="grid gap-x-6 gap-y-1 text-[var(--text-xs)] text-[var(--fg-muted)] sm:grid-cols-2">
          <div className="min-w-0 break-words">
            <dt className="inline">Can read: </dt>
            <dd className="inline">{k.scopes.length ? k.scopes.join(", ") : "nothing"}</dd>
          </div>
          <div className="min-w-0 break-words">
            <dt className="inline">Created: </dt>
            <dd className="inline">
              <DateTime value={k.createdAt} />
              {k.createdBy ? ` by ${k.createdBy}` : ""}
            </dd>
          </div>
          <div className="min-w-0 break-words">
            <dt className="inline">Last used: </dt>
            <dd className="inline">{k.lastUsedAt ? <DateTime value={k.lastUsedAt} variant="both" /> : "Never used"}</dd>
          </div>
          <div className="min-w-0 break-words">
            <dt className="inline">Expires: </dt>
            <dd className="inline">{k.expiresAt ? <DateTime value={k.expiresAt} /> : "Never"}</dd>
          </div>
        </dl>
        {canRotate && !mfaVerified && (
          <p className="text-[var(--text-xs)] text-[var(--fg-subtle)]">
            Rotating a key needs a sign-in with two-step verification.
          </p>
        )}
        {error && (
          <p role="alert" className="text-[var(--text-xs)] text-[var(--fg)]">
            Could not revoke this key: {error} It is still active.
          </p>
        )}
        <ConfirmDangerous
          open={confirming}
          onClose={() => setConfirming(false)}
          title={`Revoke ${k.name}`}
          description="Anything using this key stops working immediately. This cannot be undone; issue a new key if it is needed again."
          confirmPhrase="REVOKE"
          confirmLabel="Revoke key"
          onConfirm={async () => {
            setConfirming(false);
            setError(null);
            try {
              await revokeApiKey(k.id);
              await onChanged();
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e));
            }
          }}
        />
      </VStack>
    </Card>
  );
}

/** The one place the secret is shown. It lives in this component's state only and is gone when dismissed. */
function IssuedKey({ issued, onDone }: { issued: IssuedState; onDone: () => void }) {
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(issued.secret);
      setCopied("yes");
    } catch {
      setCopied("no");
    }
  }
  return (
    <Card>
      <VStack gap="sm">
        <p role="status" className="text-[var(--text-sm)] text-[var(--fg)]">
          Key &ldquo;{issued.name}&rdquo; {issued.kind === "rotated" ? "rotated" : "created"}. Copy it now: this is the only time it is shown. Tricognita stores only a one-way hash, so it cannot be shown again.
        </p>
        {issued.kind === "rotated" && issued.oldExpiresAt && (
          <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
            {issued.graceHours === 0 ? (
              "The old key stopped working right away."
            ) : (
              <>
                The old key is replaced and works until <DateTime value={issued.oldExpiresAt} />.
              </>
            )}
            {issued.policyCapped ? " The new key's lifetime was capped to your organisation's limit." : ""}
          </p>
        )}
        <input
          readOnly
          aria-label="New API key (shown once)"
          className={`${INPUT} font-mono`}
          value={issued.secret}
          onFocus={(e) => e.currentTarget.select()}
          autoComplete="off"
          spellCheck={false}
        />
        <HStack className="flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={() => void copy()}>
            Copy key
          </Button>
          <Button size="sm" onClick={onDone}>
            I have stored it safely
          </Button>
        </HStack>
        {copied === "yes" && <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">Copied to your clipboard.</p>}
        {copied === "no" && (
          <p role="alert" className="text-[var(--text-xs)] text-[var(--fg)]">
            Your browser did not allow copying. Select the key above and copy it by hand.
          </p>
        )}
      </VStack>
    </Card>
  );
}

function CreateKey({
  policy,
  policyLoading,
  policyFailed,
  onRetryPolicy,
  onCreated,
}: {
  policy: ApiKeyPolicy | undefined;
  policyLoading: boolean;
  policyFailed: boolean;
  onRetryPolicy: () => void;
  onCreated: (issued: IssuedState) => void;
}) {
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<ApiKeyScope[]>(["scan:read"]);
  const [days, setDays] = useState(90);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const policyKnown = policy !== undefined;
  const options = policyKnown ? allowedExpiryOptions(policy.max_expiry_days) : [];
  const selectedDays = policyKnown
    ? options.some((o) => o.days === days)
      ? days
      : defaultExpiryDays(policy.max_expiry_days)
    : days;

  const problem = !name.trim()
    ? "Give the key a name."
    : name.trim().length > 100
      ? "The name must be at most 100 characters."
      : scopes.length === 0
        ? "Choose at least one thing the key may read."
        : !policyKnown
          ? "Wait until the organisation's key lifetime limit has loaded."
          : null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (problem || !policyKnown) return;
    setBusy(true);
    setError(null);
    const trimmed = name.trim();
    try {
      const made = await createApiKey({ name: trimmed, scopes, expiry_days: selectedDays });
      onCreated({ kind: "created", name: trimmed, secret: made.key });
      setName("");
    } catch (err) {
      setError(apiKeyCreateErrorText(err, trimmed));
      onRetryPolicy();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <form onSubmit={(e) => void submit(e)} aria-label="Create an API key" className="flex flex-col gap-3">
        <p className="text-[var(--text-sm)] text-[var(--fg)]">Create a key</p>
        <label className="block">
          <span className={LABEL}>Name (what will use it)</span>
          <input
            name="name"
            className={INPUT}
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="off"
            maxLength={120}
          />
        </label>
        <fieldset className="flex flex-col gap-1">
          <legend className={LABEL}>It may read</legend>
          {SCOPES.map((s) => (
            <label key={s.id} className="flex items-start gap-2 text-[var(--text-sm)] text-[var(--fg)]">
              <input
                type="checkbox"
                name={`scope-${s.id}`}
                className="mt-1 shrink-0"
                checked={scopes.includes(s.id)}
                onChange={(e) => setScopes((cur) => (e.target.checked ? [...cur, s.id] : cur.filter((x) => x !== s.id)))}
              />
              <span className="min-w-0 break-words">
                {s.label} <span className="text-[var(--fg-muted)]">({s.allows})</span>
              </span>
            </label>
          ))}
        </fieldset>
        <label className="block max-w-xs">
          <span className={LABEL}>Expires</span>
          <select
            name="expiry"
            className={INPUT}
            value={policyKnown ? selectedDays : ""}
            disabled={!policyKnown || busy}
            onChange={(e) => setDays(Number(e.target.value))}
          >
            {!policyKnown ? (
              <option value="">{policyLoading ? "Loading allowed periods…" : "Limit not loaded"}</option>
            ) : (
              options.map((x) => (
                <option key={x.days} value={x.days}>
                  {x.label}
                </option>
              ))
            )}
          </select>
        </label>
        {policyFailed && (
          <HStack className="flex-wrap items-center gap-2">
            <span role="alert" className="text-[var(--text-xs)] text-[var(--fg)]">
              Could not load your organisation&rsquo;s key lifetime limit, so expiry choices are paused.
            </span>
            <Button type="button" variant="secondary" size="sm" onClick={onRetryPolicy}>
              Try again
            </Button>
          </HStack>
        )}
        <p className="text-[var(--text-xs)] text-[var(--fg-subtle)]">
          A key can only do what its scopes allow. Only &ldquo;Send results and start scans&rdquo; does more than read, and no key can reach another organisation&rsquo;s data.
        </p>
        <HStack className="flex-wrap items-center gap-2">
          <Button type="submit" size="sm" disabled={busy || problem !== null}>
            {busy ? "Creating…" : "Create key"}
          </Button>
          {problem && name !== "" && <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">{problem}</span>}
        </HStack>
        {error && (
          <p role="alert" className="text-[var(--text-xs)] text-[var(--fg)]">
            The key was not created: {error}
          </p>
        )}
      </form>
    </Card>
  );
}

/** apiBaseUrl is the published API host from server configuration; null when it is not configured. */
export function ApiKeysScreen({ apiBaseUrl }: { apiBaseUrl: string | null }) {
  const { role, mfaVerified, isLoading: sessionLoading } = useSession();
  const canManage = canDo(role, "manageApiKeys");

  const keysSwr = useSWR(canManage ? "admin:api-keys" : null, fetchApiKeys, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  const policySwr = useSWR(canManage ? API_KEY_POLICY_PATH : null, fetchApiKeyPolicy, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });

  const [issued, setIssued] = useState<IssuedState | null>(null);
  const [rotateTarget, setRotateTarget] = useState<ApiKeyRow | null>(null);
  const [replaced, setReplaced] = useState<Record<string, string>>({});

  if (sessionLoading) return <AuthorizingState />;
  if (!canManage) {
    return <NotAuthorizedState subject="API keys" askWho="an administrator" />;
  }

  const keysQuery = toQuery(keysSwr);
  const policyQuery = toQuery(policySwr);

  function handleRotated(res: ApiKeyRotationResult) {
    setRotateTarget(null);
    setReplaced((prev) => ({ ...prev, [res.rotated_from]: res.old_expires_at }));
    setIssued({
      kind: "rotated",
      name: res.name,
      secret: res.key,
      oldExpiresAt: res.old_expires_at,
      graceHours: res.grace_hours,
      policyCapped: res.policy_capped,
    });
    void keysSwr.mutate();
  }

  return (
    <VStack gap="lg">
      <Section
        eyebrow="Integrations"
        title="API keys"
        description="Read-only keys that let your own systems and AI assistants read your assurance data. Each key belongs to this organisation."
        spacing="sm"
      >
        <VStack gap="sm">
          {issued && <IssuedKey issued={issued} onDone={() => setIssued(null)} />}
          <QueryBoundary
            query={keysQuery}
            unavailableMessage="The list of API keys issued for this organisation."
            skeleton={<Skeleton className="h-24 w-full" />}
          >
            {(rows) =>
              rows.length === 0 ? (
                <EmptyState
                  variant="bordered"
                  title="No API key has been issued"
                  description="Create one below. Revoked keys stop working at once and are not listed."
                />
              ) : (
                <ul className="flex flex-col gap-2">
                  {rows.map((k) => (
                    <li key={k.id}>
                      <KeyRow
                        k={k}
                        replacedUntil={replaced[k.id] ?? (k.rotated && k.expiresAt ? k.expiresAt : undefined)}
                        mfaVerified={mfaVerified}
                        onRotate={setRotateTarget}
                        onChanged={() =>
                          keysSwr.mutate((prev) => (prev ?? []).filter((x) => x.id !== k.id), { revalidate: true })
                        }
                      />
                    </li>
                  ))}
                </ul>
              )
            }
          </QueryBoundary>
          <CreateKey
            policy={policyQuery.data}
            policyLoading={policyQuery.isLoading}
            policyFailed={Boolean(policyQuery.error) || policyQuery.unavailable}
            onRetryPolicy={() => {
              void policySwr.mutate();
              void keysSwr.mutate();
            }}
            onCreated={(next) => {
              setIssued(next);
              void keysSwr.mutate();
            }}
          />
        </VStack>
      </Section>

      <ApiKeyPolicySection
        query={policyQuery}
        mfaVerified={mfaVerified}
        onSaved={(next) => {
          void policySwr.mutate(next, { revalidate: false });
        }}
      />

      <ConnectMcpSection apiBaseUrl={apiBaseUrl} />

      <Section
        eyebrow="Using a key"
        title="What a key can call"
        description="Send the key as Authorization: Bearer <key> (or X-API-Key). Read-only (GET; POST only for /api/v1/mcp), up to 60 requests a minute per key."
        spacing="sm"
      >
        <Card>
          <p className="mb-3 text-[var(--text-xs)] text-[var(--fg-muted)] break-words" data-testid="api-base-url">
            {apiBaseUrl ? (
              <>
                API host: <code className="text-[var(--fg)] break-all">{apiBaseUrl}</code>. Each path below is called on this host.
              </>
            ) : (
              <>
                The API host for this deployment is not configured, so no host is shown. Ask your Tricognita engineer for
                it rather than guessing one.
              </>
            )}
          </p>
          <ul className="flex flex-col gap-1 text-[var(--text-xs)] text-[var(--fg-muted)]">
            {ENDPOINTS.map(([path, scope, what]) => (
              <li key={path} className="break-words">
                <code className="text-[var(--fg)]">{path}</code> · needs <code>{scope}</code> · {what}
              </li>
            ))}
          </ul>
          <p className="mt-3 text-[var(--text-xs)] text-[var(--fg-muted)] break-words">
            {apiBaseUrl ? (
              <>
                Public description:{" "}
                <a
                  href={`${apiBaseUrl}/api/v1/openapi.json`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-sm text-[var(--fg)] underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]"
                >
                  OpenAPI specification (<code>/api/v1/openapi.json</code>)
                </a>
                .
              </>
            ) : (
              <>
                Public description: <code className="text-[var(--fg)]">/api/v1/openapi.json</code> on your deployment&rsquo;s API host.
              </>
            )}
          </p>
          <p className="mt-3 text-[var(--text-xs)] text-[var(--fg-subtle)] max-w-[75ch]">
            A refused key gets a plain reason: unknown or malformed keys are always &ldquo;invalid_api_key&rdquo;; revoked and expired keys say so; a
            missing scope is &ldquo;insufficient_scope&rdquo;; over the limit is &ldquo;rate_limit_exceeded&rdquo; with a Retry-After. Creating, rotating, revoking
            and first use of a key are recorded in your audit trail.
          </p>
        </Card>
      </Section>

      <RotateKeyModal
        target={rotateTarget}
        onClose={() => setRotateTarget(null)}
        onRotated={handleRotated}
      />
    </VStack>
  );
}
