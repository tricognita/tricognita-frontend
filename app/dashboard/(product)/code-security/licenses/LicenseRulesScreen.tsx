"use client";

import * as React from "react";
import Link from "next/link";
import useSWR from "swr";
import { QueryBoundary } from "@/app/dashboard/(product)/admin/QueryBoundary";
import { roleMayCallApi } from "@/lib/api-authz";
import {
  LICENSE_LIST_KEYS,
  LICENSE_POLICY_PATH,
  LIST_LABEL,
  MAX_POLICY_IDS,
  fetchLicensePolicy,
  formatLicenseListInput,
  licensePolicyError,
  parseLicenseListInput,
  saveLicensePolicy,
  type LicenseListKey,
  type LicensePolicy,
  type LicensePolicyErrorInfo,
} from "@/lib/api/code-licenses";
import type { Query } from "@/lib/data";
import { isNotImplemented } from "@/lib/data/types";
import { LicensePolicyReadOnly, LicensePolicySummary, RefusedLicenseIdsAlert } from "@/lib/product/CodeLicenses";
import { AuthorizingState, Button, Card, NotAuthorizedState, PageHeader, Section, VStack } from "@/lib/ui";
import { useSession } from "@/lib/use-session";
import { CodeTabs } from "../CodeTabs";

const TITLE = "Licence rules";
const DESCRIPTION = "Set which SPDX software licences are allowed, forbidden or need review. When all three lists are empty, the rules are off.";
const MUTED = "text-[var(--text-xs)] text-[var(--fg-muted)]";
const TEXTAREA =
  "w-full rounded-[var(--radius-tight)] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-3 py-2 font-mono text-[var(--text-xs)] text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)] disabled:opacity-[var(--disabled-opacity)]";

const LIST_HELP: Record<LicenseListKey, string> = {
  allowed: "Licences your software may use.",
  forbidden: "Licences your software must not use.",
  review: "Licences someone must review before use.",
};

const once = { revalidateOnFocus: false, shouldRetryOnError: false };

export function LicenseRulesScreen() {
  const { role, mfaVerified, isLoading } = useSession();
  if (isLoading) return <AuthorizingState />;
  if (!roleMayCallApi(role, LICENSE_POLICY_PATH, "GET")) {
    return (
      <VStack gap="lg">
        <PageHeader title={TITLE} description={DESCRIPTION} />
        <NotAuthorizedState subject="licence rules" askWho="an administrator" />
      </VStack>
    );
  }
  const isAdmin = role === "ADMIN" && roleMayCallApi(role, LICENSE_POLICY_PATH, "PUT");
  return <LicenseRulesContent isAdmin={isAdmin} mfaVerified={mfaVerified} />;
}

function LicenseRulesContent({ isAdmin, mfaVerified }: { isAdmin: boolean; mfaVerified: boolean }) {
  const swr = useSWR<LicensePolicy, Error>(LICENSE_POLICY_PATH, fetchLicensePolicy, once);
  const query: Query<LicensePolicy> = {
    data: swr.data,
    isLoading: swr.isLoading,
    error: swr.error && !isNotImplemented(swr.error) ? swr.error : undefined,
    unavailable: isNotImplemented(swr.error),
    refresh: () => void swr.mutate(),
  };

  return (
    <VStack gap="lg">
      <PageHeader title={TITLE} description={DESCRIPTION} />
      <CodeTabs active="licenses" />
      <QueryBoundary query={query} unavailableMessage="Licence rules for software components.">
        {(policy) => (
          <LicenseRulesLoaded
            policy={policy}
            isAdmin={isAdmin}
            mfaVerified={mfaVerified}
            onUpdated={(next) => swr.mutate(next, { revalidate: false })}
            onReload={() => swr.mutate()}
          />
        )}
      </QueryBoundary>
    </VStack>
  );
}

function LicenseRulesLoaded({
  policy,
  isAdmin,
  mfaVerified,
  onUpdated,
  onReload,
}: {
  policy: LicensePolicy;
  isAdmin: boolean;
  mfaVerified: boolean;
  onUpdated: (next: LicensePolicy) => Promise<LicensePolicy | undefined>;
  onReload: () => Promise<LicensePolicy | undefined>;
}) {
  const [draft, setDraft] = React.useState<Record<LicenseListKey, string>>(() => ({
    allowed: formatLicenseListInput(policy.allowed),
    forbidden: formatLicenseListInput(policy.forbidden),
    review: formatLicenseListInput(policy.review),
  }));
  const [saving, setSaving] = React.useState(false);
  const [reloading, setReloading] = React.useState(false);
  const [savedVersion, setSavedVersion] = React.useState<number | null>(null);
  const [errorInfo, setErrorInfo] = React.useState<LicensePolicyErrorInfo | null>(null);
  const inFlight = React.useRef(false);

  const mayEdit = isAdmin && mfaVerified;

  // Keep the draft in sync when the loaded policy changes via save or reload.
  const applyPolicy = (next: LicensePolicy) => {
    setDraft({
      allowed: formatLicenseListInput(next.allowed),
      forbidden: formatLicenseListInput(next.forbidden),
      review: formatLicenseListInput(next.review),
    });
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!mayEdit || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setSavedVersion(null);
    setErrorInfo(null);

    const lists = {
      allowed: parseLicenseListInput(draft.allowed),
      forbidden: parseLicenseListInput(draft.forbidden),
      review: parseLicenseListInput(draft.review),
    };

    try {
      const updated = await saveLicensePolicy(policy.version, lists);
      applyPolicy(updated);
      await onUpdated(updated);
      setSavedVersion(updated.version);
    } catch (err) {
      setErrorInfo(licensePolicyError(err, lists));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  async function reloadCurrent() {
    if (inFlight.current) return;
    inFlight.current = true;
    setReloading(true);
    setSavedVersion(null);
    try {
      const fresh = await onReload();
      if (fresh) applyPolicy(fresh);
      setErrorInfo(null);
    } catch (err) {
      setErrorInfo(licensePolicyError(err));
    } finally {
      inFlight.current = false;
      setReloading(false);
    }
  }

  return (
    <VStack gap="lg">
      <LicensePolicySummary policy={policy} />

      <Section title="SPDX identifier lists" spacing="sm">
        {!isAdmin && (
          <p className={MUTED}>
            Your role can read licence rules. An administrator with two-step verification can change them.
          </p>
        )}
        {isAdmin && !mfaVerified && (
          <p className={MUTED}>
            Changing licence rules needs a sign-in with two-step verification. Set it up under{" "}
            <Link href="/dashboard/account/security" className="underline">
              Account security
            </Link>
            , then sign in again.
          </p>
        )}

        {mayEdit ? (
          <form onSubmit={(e) => void submit(e)} noValidate aria-label="Licence rules" aria-busy={saving || reloading}>
            <VStack gap="md">
              <p className={MUTED}>
                Enter one SPDX identifier per line (or separate with commas), up to {MAX_POLICY_IDS} per list. Lists cannot overlap.
                Operators such as AND, OR and WITH, and NONE or NOASSERTION, are refused. Leave all three lists empty to turn the rules off.
              </p>
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
                {LICENSE_LIST_KEYS.map((key) => {
                  const id = `license-list-${key}`;
                  const helpId = `${id}-help`;
                  const count = parseLicenseListInput(draft[key]).length;
                  return (
                    <Card key={key}>
                      <label htmlFor={id} className="flex flex-col gap-1">
                        <span className="flex items-center justify-between gap-2">
                          <span className="text-[var(--text-sm)] font-medium text-[var(--fg)]">{LIST_LABEL[key]}</span>
                          <span className="text-[var(--text-xs)] tabular-nums text-[var(--fg-muted)]">
                            {count} {count === 1 ? "identifier" : "identifiers"}
                          </span>
                        </span>
                        <span id={helpId} className={MUTED}>
                          {LIST_HELP[key]}
                        </span>
                        <textarea
                          id={id}
                          rows={8}
                          className={TEXTAREA}
                          aria-describedby={helpId}
                          placeholder="One SPDX identifier per line"
                          value={draft[key]}
                          disabled={saving || reloading}
                          onChange={(e) => {
                            setDraft({ ...draft, [key]: e.target.value });
                            setSavedVersion(null);
                          }}
                        />
                      </label>
                    </Card>
                  );
                })}
              </div>

              {errorInfo && <RefusedLicenseIdsAlert info={errorInfo} />}

              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" size="sm" variant="primary" loading={saving} disabled={saving || reloading}>
                  Save rules
                </Button>
                {(errorInfo?.conflict || errorInfo) && (
                  <Button type="button" size="sm" variant="secondary" loading={reloading} disabled={saving || reloading} onClick={() => void reloadCurrent()}>
                    Reload current rules
                  </Button>
                )}
                <span role="status" className={MUTED}>
                  {savedVersion !== null ? `Saved as version ${savedVersion}.` : ""}
                </span>
              </div>
            </VStack>
          </form>
        ) : (
          <LicensePolicyReadOnly policy={policy} />
        )}
      </Section>
    </VStack>
  );
}
