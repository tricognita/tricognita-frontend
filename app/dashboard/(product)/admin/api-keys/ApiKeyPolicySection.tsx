"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Card, DateTime, Section, Skeleton, VStack } from "@/lib/ui";
import type { Query } from "@/lib/data";
import {
  API_KEY_POLICY_MAX_DAYS,
  API_KEY_POLICY_MIN_DAYS,
  apiKeyPolicyErrorText,
  parsePolicyDraft,
  saveApiKeyPolicy,
  type ApiKeyPolicy,
} from "@/lib/api/api-keys";
import { QueryBoundary } from "../QueryBoundary";

const TEXT = "text-[var(--text-sm)] text-[var(--fg)]";
const HINT = "text-[var(--text-xs)] text-[var(--fg-muted)]";
const INPUT =
  "rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-[var(--text-sm)] text-[var(--fg)] w-full max-w-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]";
const LABEL = "text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]";

/** Organisation's longest allowed API key lifetime. Administrators with two-step verification only. */
export function ApiKeyPolicySection({
  query,
  mfaVerified,
  onSaved,
}: {
  query: Query<ApiKeyPolicy>;
  mfaVerified: boolean;
  onSaved: (policy: ApiKeyPolicy) => void;
}) {
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const inFlight = useRef(false);

  const policyVersion = query.data?.version;
  const policyMaxDays = query.data?.max_expiry_days;

  useEffect(() => {
    if (policyVersion === undefined) return;
    setDraft(policyMaxDays === null || policyMaxDays === undefined ? "" : String(policyMaxDays));
    setError(null);
  }, [policyVersion, policyMaxDays]);

  function reload() {
    setError(null);
    setSaved(false);
    query.refresh();
  }

  async function submit(e: React.FormEvent, current: ApiKeyPolicy) {
    e.preventDefault();
    if (inFlight.current) return;
    setSaved(false);
    const parsed = parsePolicyDraft(draft);
    if (!parsed.ok) {
      setError(parsed.message);
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setError(null);
    try {
      const next = await saveApiKeyPolicy(current.version, parsed.maxExpiryDays);
      onSaved(next);
      setDraft(next.max_expiry_days === null ? "" : String(next.max_expiry_days));
      setSaved(true);
    } catch (err) {
      setError(apiKeyPolicyErrorText(err));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <Section
      eyebrow="Key lifetime"
      title="Longest allowed key life"
      description={`Set no limit, or between ${API_KEY_POLICY_MIN_DAYS} and ${API_KEY_POLICY_MAX_DAYS} days. New keys must stay within this limit. Rotating a key caps the new key to this limit.`}
      spacing="sm"
    >
      <QueryBoundary
        query={query}
        unavailableMessage="Your organisation's longest allowed API key lifetime."
        skeleton={<Skeleton className="h-24 w-full" />}
      >
        {(policy) => (
          <Card>
            <form onSubmit={(e) => void submit(e, policy)} noValidate aria-label="Longest allowed key life">
              <VStack gap="sm">
                <p className={HINT}>
                  {policy.max_expiry_days === null
                    ? "Current limit: none (new keys may expire in 30 days to 1 year, or never)."
                    : `Current limit: ${policy.max_expiry_days} days.`}
                </p>
                <label className="flex flex-col gap-1">
                  <span className={LABEL}>Longest allowed key life (days)</span>
                  <input
                    type="text"
                    name="max_expiry_days"
                    inputMode="numeric"
                    maxLength={3}
                    placeholder="No limit"
                    className={INPUT}
                    value={draft}
                    disabled={saving || !mfaVerified}
                    onChange={(e) => {
                      setDraft(e.target.value);
                      setSaved(false);
                    }}
                  />
                </label>
                <p className={HINT}>
                  Leave empty for no limit, or enter a whole number from {API_KEY_POLICY_MIN_DAYS} to {API_KEY_POLICY_MAX_DAYS}.
                </p>
                {policy.updated_at && (
                  <p className={HINT}>
                    Last changed <DateTime value={policy.updated_at} variant="relative" />
                  </p>
                )}
                {!mfaVerified && (
                  <p className={HINT}>
                    Changing this limit needs a sign-in with two-step verification.
                  </p>
                )}
                {error && (
                  <p role="alert" className={TEXT}>
                    {error}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="submit" size="sm" variant="primary" loading={saving} disabled={saving || !mfaVerified}>
                    Save limit
                  </Button>
                  {error && (
                    <Button type="button" size="sm" variant="secondary" disabled={saving} onClick={reload}>
                      Reload
                    </Button>
                  )}
                  <span role="status" className={HINT}>
                    {saved ? "Saved." : ""}
                  </span>
                </div>
              </VStack>
            </form>
          </Card>
        )}
      </QueryBoundary>
    </Section>
  );
}
