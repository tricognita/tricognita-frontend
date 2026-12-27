"use client";

import * as React from "react";
import { Button, Card, Section, VStack } from "@/lib/ui";
import { isDeniedError } from "@/lib/api/client";
import {
  AI_EXPLAIN_QUESTION_MAX,
  explainErrorText,
  fetchAiExplainSettings,
  isAiExplainEnabled,
  questionLength,
  requestFindingExplanation,
  type AiExplainSettings,
  type FindingExplanation,
} from "@/lib/api/finding-explain";
import { AiExplainDisabledNotice, ExplainAnswerView } from "@/lib/product/FindingExplain";
import { useSession } from "@/lib/use-session";

const TEXTAREA =
  "w-full rounded-[var(--radius-tight)] border border-[var(--border-default)] bg-transparent px-3 py-2 text-[var(--text-sm)] text-[var(--fg)] placeholder:text-[var(--fg-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]";

/**
 * Finding detail "Explain this finding" panel.
 * Nothing is sent to the model without a click, and no answer is kept in the browser.
 */
export function ExplainFindingPanel({ findingId }: { findingId: string }) {
  const { role } = useSession();
  const isAdmin = role === "ADMIN";

  const [settings, setSettings] = React.useState<AiExplainSettings | null>(null);
  const [settingsError, setSettingsError] = React.useState<Error | null>(null);
  const [settingsLoading, setSettingsLoading] = React.useState(true);
  const [reloadNonce, setReloadNonce] = React.useState(0);

  const [question, setQuestion] = React.useState("");
  const [asking, setAsking] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [answer, setAnswer] = React.useState<FindingExplanation | null>(null);
  const inFlight = React.useRef(false);
  const mounted = React.useRef(true);
  const questionId = React.useId();
  const countId = React.useId();

  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  React.useEffect(() => {
    setQuestion("");
    setAnswer(null);
    setError(null);
  }, [findingId]);

  React.useEffect(() => {
    let live = true;
    setSettingsLoading(true);
    setSettingsError(null);
    fetchAiExplainSettings()
      .then((s) => {
        if (live) {
          setSettings(s);
          setSettingsLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (live) {
          setSettings(null);
          setSettingsError(err instanceof Error ? err : new Error(String(err)));
          setSettingsLoading(false);
        }
      });
    return () => {
      live = false;
    };
  }, [reloadNonce]);

  const len = questionLength(question);
  const enabled = isAiExplainEnabled(settings);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (inFlight.current || !enabled) return;
    if (len > AI_EXPLAIN_QUESTION_MAX) {
      setError(`Enter a question of at most ${AI_EXPLAIN_QUESTION_MAX} characters, or leave it blank.`);
      return;
    }
    inFlight.current = true;
    setAsking(true);
    setError(null);
    setAnswer(null);
    try {
      const result = await requestFindingExplanation(findingId, question);
      if (mounted.current) setAnswer(result);
    } catch (err) {
      if (mounted.current) setError(explainErrorText(err));
    } finally {
      inFlight.current = false;
      if (mounted.current) setAsking(false);
    }
  }

  if (settingsLoading) return null;

  if (settingsError) {
    if (!isAdmin) return null;
    if (isDeniedError(settingsError)) return null;
    return (
      <Section title="Explain this finding" spacing="lg">
        <Card>
          <VStack gap="sm">
            <p role="alert" className="text-[var(--text-sm)] text-[var(--status-danger)] break-words">
              Could not check whether AI explanations are enabled.
            </p>
            <div>
              <Button size="sm" variant="secondary" onClick={() => setReloadNonce((n) => n + 1)}>
                Try again
              </Button>
            </div>
          </VStack>
        </Card>
      </Section>
    );
  }

  if (!settings || !enabled) {
    if (!isAdmin) return null;
    return (
      <Section title="Explain this finding" spacing="lg">
        <Card density="compact">
          <AiExplainDisabledNotice providerConfigured={Boolean(settings?.provider_configured)} />
        </Card>
      </Section>
    );
  }

  return (
    <Section title="Explain this finding" spacing="lg">
      <Card>
        <VStack gap="md">
          <form onSubmit={(e) => void submit(e)} noValidate aria-label="Explain this finding">
            <VStack gap="sm">
              <div className="flex flex-col gap-1">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <label htmlFor={questionId} className="text-[var(--text-xs)] font-medium text-[var(--fg)]">
                    Optional question (up to {AI_EXPLAIN_QUESTION_MAX} characters)
                  </label>
                  <span id={countId} className="text-[var(--text-xs)] text-[var(--fg-muted)] tabular-nums">
                    {len} / {AI_EXPLAIN_QUESTION_MAX}
                  </span>
                </div>
                <textarea
                  id={questionId}
                  rows={2}
                  maxLength={AI_EXPLAIN_QUESTION_MAX}
                  value={question}
                  disabled={asking}
                  aria-describedby={countId}
                  placeholder="Ask about this finding (optional)"
                  onChange={(e) => setQuestion(e.target.value)}
                  className={TEXTAREA}
                />
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <Button type="submit" size="sm" variant="primary" loading={asking} disabled={asking}>
                  Explain this finding
                </Button>
                <span role="status" className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                  {asking ? "Requesting explanation…" : ""}
                </span>
              </div>
            </VStack>
          </form>

          {error && (
            <p role="alert" className="text-[var(--text-sm)] text-[var(--status-danger)] break-words">
              {error}
            </p>
          )}

          {answer && <ExplainAnswerView explanation={answer} />}
        </VStack>
      </Card>
    </Section>
  );
}
