"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Card, DateTime, Section, Skeleton, VStack } from "@/lib/ui";
import {
  SLA_MAX_DAYS,
  SLA_SEVERITIES,
  fetchSlaPolicy,
  saveSlaPolicy,
  slaDraft,
  slaDraftDays,
  slaPolicyErrorText,
  type SlaDraft,
  type SlaPolicy,
} from "@/lib/api/finding-sla";

const TEXT = "text-[var(--text-sm)] text-[var(--fg)]";
const HINT = "text-[var(--text-xs)] text-[var(--fg-muted)]";
const INPUT =
  "w-full rounded border border-[var(--border)] bg-transparent px-3 py-2 text-[var(--text-sm)] text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]";

/** Days to fix per severity. Administrators with two-step verification only; the API enforces it. */
export function SlaPolicySection({ mfaVerified }: { mfaVerified: boolean }) {
  const [policy, setPolicy] = useState<SlaPolicy | null>(null);
  const [draft, setDraft] = useState<SlaDraft | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // State updates lag a fast second press; the ref does not.
  const inFlight = useRef(false);

  const show = (p: SlaPolicy) => {
    setPolicy(p);
    setDraft(slaDraft(p));
  };

  useEffect(() => {
    let live = true;
    fetchSlaPolicy()
      .then((p) => {
        if (live) show(p);
      })
      .catch(() => {
        if (live) setLoadFailed(true);
      });
    return () => {
      live = false;
    };
  }, [reload]);

  function again() {
    setPolicy(null);
    setLoadFailed(false);
    setError(null);
    setSaved(false);
    setReload((n) => n + 1);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (inFlight.current || !policy || !draft) return;
    setSaved(false);
    const days = slaDraftDays(draft);
    if (!days) {
      setError(`Enter whole days from 1 to ${SLA_MAX_DAYS}, or leave a field empty.`);
      return;
    }
    inFlight.current = true;
    setSaving(true);
    setError(null);
    try {
      show(await saveSlaPolicy(policy.version, days));
      setSaved(true);
    } catch (err) {
      setError(slaPolicyErrorText(err));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <Section
      eyebrow="Findings"
      title="Fix deadlines"
      description="Days to fix a finding, counted from the day it was first seen. A due date set on a finding by hand wins."
      spacing="sm"
    >
      <Card>
        {loadFailed ? (
          <VStack gap="sm">
            <p role="alert" className={TEXT}>The deadlines could not be loaded.</p>
            <div><Button size="sm" variant="secondary" onClick={again}>Try again</Button></div>
          </VStack>
        ) : !policy || !draft ? (
          <Skeleton className="h-24 w-full" />
        ) : (
          <form onSubmit={(e) => void submit(e)} noValidate aria-label="Fix deadlines">
            <VStack gap="sm">
              <p className={HINT}>
                {policy.version === 0 ? "No deadlines are set yet. " : null}
                Leave a field empty for no deadline. A change applies to all open findings at once, and those already past their
                new date are alerted. Alerts go to the routes that exist at that moment, so add your alert routes first.
              </p>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                {SLA_SEVERITIES.map((s) => (
                  <label key={s} className="flex min-w-0 flex-col gap-1">
                    <span className={`capitalize ${TEXT}`}>{s}</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={3}
                      className={INPUT}
                      aria-label={`Days to fix ${s} findings`}
                      placeholder="No deadline"
                      value={draft[s]}
                      disabled={saving || !mfaVerified}
                      onChange={(e) => {
                        setDraft({ ...draft, [s]: e.target.value });
                        setSaved(false);
                      }}
                    />
                  </label>
                ))}
              </div>
              {policy.updatedAt && <p className={HINT}>Last changed <DateTime value={policy.updatedAt} variant="relative" /></p>}
              {!mfaVerified && <p className={HINT}>Changing the deadlines needs a sign-in with two-step verification.</p>}
              {error && <p role="alert" className={TEXT}>{error}</p>}
              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" size="sm" variant="primary" loading={saving} disabled={saving || !mfaVerified}>Save</Button>
                {error && <Button type="button" size="sm" variant="secondary" disabled={saving} onClick={again}>Reload</Button>}
                <span role="status" className={HINT}>{saved ? "Saved." : ""}</span>
              </div>
            </VStack>
          </form>
        )}
      </Card>
    </Section>
  );
}
