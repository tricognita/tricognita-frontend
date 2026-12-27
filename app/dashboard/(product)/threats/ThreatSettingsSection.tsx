"use client";

import * as React from "react";
import useSWR from "swr";
import { Button, Card, DateTime, ErrorState, Section, Skeleton, VStack } from "@/lib/ui";
import { isDeniedError } from "@/lib/api/client";
import {
  THREAT_RETENTION_MAX_DAYS,
  THREAT_RETENTION_MIN_DAYS,
  THREAT_SETTINGS_PATH,
  fetchThreatSettings,
  parseRetentionDraft,
  saveThreatSettings,
  settingsErrorText,
  type ThreatSettings,
} from "@/lib/api/threats";

const INPUT =
  "w-full rounded-[var(--radius-tight)] border border-[var(--border)] bg-transparent px-3 py-1.5 text-[var(--text-sm)] text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)] sm:w-28";

/** How long threat events and detections are kept (7 to 365 days). Editable only by ADMIN with MFA. */
export function ThreatSettingsSection({ isAdmin, mfaVerified }: { isAdmin: boolean; mfaVerified: boolean }) {
  const settings = useSWR<ThreatSettings, Error>(THREAT_SETTINGS_PATH, fetchThreatSettings, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  const [draft, setDraft] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [saved, setSaved] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const inFlight = React.useRef(false);

  const data = settings.data;
  const minDays = data?.min_days ?? THREAT_RETENTION_MIN_DAYS;
  const maxDays = data?.max_days ?? THREAT_RETENTION_MAX_DAYS;
  const mayEdit = isAdmin && mfaVerified;

  React.useEffect(() => {
    if (data) setDraft(String(data.retention_days));
  }, [data]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (inFlight.current || !data || !mayEdit) return;
    setSaved(false);
    const days = parseRetentionDraft(draft, minDays, maxDays);
    if (days === null) {
      setError(`Enter a whole number of days from ${minDays} to ${maxDays}.`);
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setError(null);
    try {
      const updated = await saveThreatSettings(days);
      await settings.mutate(updated, { revalidate: false });
      setDraft(String(updated.retention_days));
      setSaved(true);
    } catch (err) {
      setError(settingsErrorText(err));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <Section
      title="Event retention"
      description={`How long threat events and detections are kept (${THREAT_RETENTION_MIN_DAYS} to ${THREAT_RETENTION_MAX_DAYS} days).`}
      spacing="lg"
    >
      <Card>
        {settings.isLoading ? (
          <Skeleton className="h-16 w-full" />
        ) : isDeniedError(settings.error) ? (
          <ErrorState
            variant="denied"
            density="inline"
            title="You do not have access to event retention settings"
            description="Your role is not permitted to read this. Ask an administrator if you need it."
          />
        ) : settings.error || !data ? (
          <VStack gap="sm">
            <p role="alert" className="text-[var(--text-sm)] text-[var(--status-danger)]">
              Event retention settings could not be loaded. {settings.error?.message ?? ""}
            </p>
            <div>
              <Button size="sm" variant="secondary" onClick={() => void settings.mutate()}>Try again</Button>
            </div>
          </VStack>
        ) : !isAdmin ? (
          <VStack gap="xs">
            <p className="text-[var(--text-sm)] text-[var(--fg)]">
              Events are kept for <span className="font-semibold tabular-nums">{data.retention_days}</span> {data.retention_days === 1 ? "day" : "days"}.
            </p>
            {data.updated_at && (
              <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                Last changed <DateTime value={data.updated_at} variant="relative" />
              </p>
            )}
            <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
              Only an administrator with two-step verification can change this.
            </p>
          </VStack>
        ) : (
          <form onSubmit={(e) => void submit(e)} noValidate aria-label="Event retention">
            <VStack gap="sm">
              <div className="flex flex-wrap items-end gap-3">
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]">
                    Days to keep events ({minDays} to {maxDays})
                  </span>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={3}
                    value={draft}
                    disabled={saving || !mayEdit}
                    onChange={(e) => {
                      setDraft(e.target.value);
                      setSaved(false);
                    }}
                    className={INPUT}
                  />
                </label>
                <Button type="submit" size="sm" variant="primary" loading={saving} disabled={saving || !mayEdit}>
                  Save
                </Button>
                <span role="status" className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                  {saved ? "Saved." : ""}
                </span>
              </div>
              {data.updated_at && (
                <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                  Last changed <DateTime value={data.updated_at} variant="relative" />
                </p>
              )}
              {!mfaVerified && (
                <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                  Changing how long events are kept needs a sign-in with two-step verification.
                </p>
              )}
              {error && (
                <p role="alert" className="text-[var(--text-xs)] text-[var(--status-danger)]">
                  {error}
                </p>
              )}
            </VStack>
          </form>
        )}
      </Card>
    </Section>
  );
}
