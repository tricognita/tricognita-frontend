"use client";

import * as React from "react";
import useSWR from "swr";
import { Button, Card, DateTime, ErrorState, Modal, Section, Skeleton, VStack } from "@/lib/ui";
import { isDeniedError } from "@/lib/api/client";
import {
  AI_EXPLAIN_SETTINGS_PATH,
  aiSettingsErrorText,
  fetchAiExplainSettings,
  isAiExplainEnabled,
  saveAiExplainSettings,
  type AiExplainSettings,
} from "@/lib/api/finding-explain";

/** Organisation settings section for AI explanations of findings. Editable by ADMIN with MFA. */
export function AiExplainSettingsSection({ isAdmin, mfaVerified }: { isAdmin: boolean; mfaVerified: boolean }) {
  const settings = useSWR<AiExplainSettings, Error>(AI_EXPLAIN_SETTINGS_PATH, fetchAiExplainSettings, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [saved, setSaved] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const inFlight = React.useRef(false);
  const switchLabelId = React.useId();
  const disclosureId = React.useId();

  const data = settings.data;
  const isOn = isAiExplainEnabled(data);
  const providerConfigured = Boolean(data?.provider_configured);
  const mayEdit = isAdmin && mfaVerified && providerConfigured;

  async function apply(next: boolean) {
    if (inFlight.current || !data || !mayEdit) return;
    inFlight.current = true;
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const updated = await saveAiExplainSettings(next);
      await settings.mutate(updated, { revalidate: false });
      setConfirmOpen(false);
      setSaved(true);
    } catch (err) {
      setConfirmOpen(false);
      setError(aiSettingsErrorText(err));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  function onSwitchClick() {
    if (!mayEdit || saving) return;
    setSaved(false);
    setError(null);
    if (isOn) {
      void apply(false);
    } else {
      setConfirmOpen(true);
    }
  }

  return (
    <Section
      eyebrow="Findings"
      title="AI explanations"
      description="Allow users to ask for a plain-text explanation of one finding."
      spacing="sm"
    >
      <Card>
        {settings.isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : isDeniedError(settings.error) ? (
          <ErrorState
            variant="denied"
            density="inline"
            title="You do not have access to AI explanation settings"
            description="Your role is not permitted to read this. Ask an administrator if you need it."
          />
        ) : settings.error || !data ? (
          <VStack gap="sm">
            <p role="alert" className="text-[var(--text-sm)] text-[var(--status-danger)] break-words">
              AI explanation settings could not be loaded. {settings.error?.message ?? ""}
            </p>
            <div>
              <Button size="sm" variant="secondary" onClick={() => void settings.mutate()}>
                Try again
              </Button>
            </div>
          </VStack>
        ) : (
          <VStack gap="sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <span id={switchLabelId} className="text-[var(--text-sm)] font-medium text-[var(--fg)]">
                  Allow AI explanations
                </span>
                <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                  {isOn ? "On" : "Off"}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={isOn}
                aria-labelledby={switchLabelId}
                aria-describedby={disclosureId}
                disabled={!mayEdit || saving}
                onClick={onSwitchClick}
                className={[
                  "relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface-raised)]",
                  "disabled:cursor-not-allowed disabled:opacity-[var(--disabled-opacity)]",
                  isOn
                    ? "border-[var(--brand-primary)] bg-[var(--brand-primary)]"
                    : "border-[var(--border-default)] bg-[var(--surface-canvas)]",
                ].join(" ")}
              >
                <span className="sr-only">{isOn ? "Turn off AI explanations" : "Turn on AI explanations"}</span>
                <span
                  aria-hidden="true"
                  className={[
                    "inline-block size-4 rounded-full bg-[var(--fg)] transition-transform",
                    isOn ? "translate-x-6 bg-[var(--on-state)]" : "translate-x-1",
                  ].join(" ")}
                />
              </button>
            </div>

            <dl className="grid gap-3 sm:grid-cols-2">
              <div className="min-w-0">
                <dt className="text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]">Provider</dt>
                <dd className="text-[var(--text-sm)] text-[var(--fg)] break-words">
                  {providerConfigured && data.provider ? data.provider : "Not configured"}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]">Model</dt>
                <dd className="text-[var(--text-sm)] text-[var(--fg)] break-words">
                  {providerConfigured && data.model ? data.model : "Not configured"}
                </dd>
              </div>
            </dl>

            <p id={disclosureId} className="text-[var(--text-sm)] text-[var(--fg)] whitespace-pre-wrap break-words">
              {data.disclosure}
            </p>

            <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
              If the provider or model changes, AI explanations switch off until an administrator turns them on again.
            </p>

            {!providerConfigured && (
              <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                This switch stays off and disabled until an AI provider is configured for this deployment.
              </p>
            )}

            {providerConfigured && !mfaVerified && (
              <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                Changing this setting needs a sign-in with two-step verification.
              </p>
            )}

            {data.updated_at && (
              <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                Last changed <DateTime value={data.updated_at} variant="relative" />
              </p>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <span role="status" className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                {saved ? "Saved." : saving ? "Saving…" : ""}
              </span>
            </div>

            {error && (
              <p role="alert" className="text-[var(--text-xs)] text-[var(--status-danger)] break-words">
                {error}
              </p>
            )}

            <Modal
              open={confirmOpen}
              onClose={() => {
                if (!saving) setConfirmOpen(false);
              }}
              title="Turn on AI explanations?"
              footer={
                <>
                  <Button variant="ghost" size="sm" disabled={saving} onClick={() => setConfirmOpen(false)}>
                    Cancel
                  </Button>
                  <Button variant="primary" size="sm" loading={saving} disabled={saving} onClick={() => void apply(true)}>
                    Turn on
                  </Button>
                </>
              }
            >
              <VStack gap="sm">
                <p className="text-[var(--text-sm)] text-[var(--fg)] whitespace-pre-wrap break-words">
                  {data.disclosure}
                </p>
                <dl className="grid gap-3 sm:grid-cols-2">
                  <div className="min-w-0">
                    <dt className="text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]">Provider</dt>
                    <dd className="text-[var(--text-sm)] text-[var(--fg)] break-words">{data.provider}</dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]">Model</dt>
                    <dd className="text-[var(--text-sm)] text-[var(--fg)] break-words">{data.model}</dd>
                  </div>
                </dl>
                <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                  If the provider or model changes, AI explanations switch off until an administrator turns them on again.
                </p>
              </VStack>
            </Modal>
          </VStack>
        )}
      </Card>
    </Section>
  );
}
