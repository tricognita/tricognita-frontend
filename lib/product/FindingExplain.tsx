"use client";

import {
  resolveStatementReferences,
  verdictControlStatusLabel,
  verdictEvidenceStateLabel,
  verdictStatusLabel,
  type FindingExplanation,
} from "@/lib/api/finding-explain";
import { VStack } from "@/lib/ui";

/**
 * Pure presentation components for finding AI explanations.
 * All text from the API and model is rendered strictly as plain text (never HTML).
 * AI statements are styled neutrally so they never look like a status.
 */

export function AiExplainDisabledNotice({ providerConfigured }: { providerConfigured: boolean }) {
  return (
    <p className="text-[var(--text-sm)] text-[var(--fg-muted)] break-words">
      {providerConfigured ? "AI explanations are off for your organisation. Turn them on in " : "AI explanations are off because no AI provider is configured. Review this in "}
      <a
        href="/dashboard/admin/settings"
        className="text-[var(--fg)] underline underline-offset-2 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]"
      >
        organisation settings
      </a>
      .
    </p>
  );
}

export function ExplainAnswerView({ explanation }: { explanation: FindingExplanation }) {
  const { verdict, statements, references, model } = explanation;
  return (
    <VStack gap="md">
      <div
        className="rounded-[var(--radius-panel)] border border-[var(--border-default)] bg-[var(--surface-base)] p-3"
        aria-label="From your data"
      >
        <h3 className="text-[var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--fg-muted)]">
          From your data
        </h3>
        <dl className="mt-2 grid gap-3 sm:grid-cols-3">
          <div className="min-w-0">
            <dt className="text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]">Status</dt>
            <dd className="text-[var(--text-sm)] text-[var(--fg)] break-words">{verdictStatusLabel(verdict.status)}</dd>
            {verdict.notAssessedReason && (
              <p className="text-[var(--text-xs)] text-[var(--fg-muted)] break-words">{verdict.notAssessedReason}</p>
            )}
          </div>
          <div className="min-w-0">
            <dt className="text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]">Control status</dt>
            <dd className="text-[var(--text-sm)] text-[var(--fg)] break-words">{verdictControlStatusLabel(verdict.controlStatus)}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]">Evidence state</dt>
            <dd className="text-[var(--text-sm)] text-[var(--fg)] break-words">{verdictEvidenceStateLabel(verdict.evidenceState)}</dd>
          </div>
        </dl>
      </div>

      <div
        className="rounded-[var(--radius-panel)] border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3"
        aria-label="Written by AI, may be wrong"
      >
        <h3 className="text-[var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--fg-muted)]">
          Written by AI, may be wrong
        </h3>
        {(model.provider || model.model) && (
          <p className="mt-1 text-[var(--text-xs)] text-[var(--fg-subtle)] break-words">
            {[model.provider, model.model].filter(Boolean).join(" / ")}
          </p>
        )}
        <ul className="mt-3 space-y-3">
          {statements.map((st, idx) => {
            const refs = resolveStatementReferences(st.refs, references);
            return (
              <li key={idx} className="min-w-0">
                <p className="text-[var(--text-sm)] text-[var(--fg)] whitespace-pre-wrap break-words">{st.text}</p>
                <p className="mt-1 text-[var(--text-xs)] text-[var(--fg-muted)] break-words">
                  References: {refs.map((r) => `${r.kind}: ${r.label}`).join("; ")}
                </p>
              </li>
            );
          })}
        </ul>
      </div>
    </VStack>
  );
}
