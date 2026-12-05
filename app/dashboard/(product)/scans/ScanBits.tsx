"use client";

import { Badge, EmptyState } from "@/lib/ui";
import {
  STATUS_INTENT,
  STATUS_LABEL,
  describeResult,
  type Scan,
  type ScanSummary,
  type VerdictOrUnknown,
} from "@/lib/api/scans";

/** Shared pieces of the extended-scan screens. Every verdict goes through describeResult, never a local label. */

export const INPUT =
  "rounded-[var(--radius-tight)] border border-[var(--border-default)] bg-[var(--surface-raised)] px-3 py-2 text-[var(--text-sm)] text-[var(--fg)] placeholder:text-[var(--fg-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]";
export const LABEL = "text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]";

export function NotEnabledState() {
  return (
    <EmptyState
      variant="bordered"
      title="Extended scanning is not enabled on this environment"
      description="This Tricognita API does not offer extended scans yet. Your controls, findings and verification runs are not affected."
    />
  );
}

export function StatusBadge({ scan }: { scan: Pick<Scan, "status" | "cancelRequested"> }) {
  const status = scan.cancelRequested && scan.status === "running" ? "cancel_requested" : scan.status;
  return (
    <Badge intent={STATUS_INTENT[status]} size="xs">
      {STATUS_LABEL[status]}
    </Badge>
  );
}

export function VerdictBadge({
  verdict,
  mutedStatus,
}: {
  verdict: VerdictOrUnknown;
  mutedStatus?: "PASS" | "FAIL" | null;
}) {
  const d = describeResult({ verdict, reason: null, mutedStatus });
  return (
    <Badge intent={d.intent} size="xs" title={d.meaning} data-verdict={verdict}>
      {d.label}
    </Badge>
  );
}

/** "3 fail · 1 muted fail · …": the summary in one line, passing last, and never a total "score". */
export function SummaryLine({ summary }: { summary: ScanSummary | null }) {
  if (!summary) return <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">No results yet</span>;
  const parts: Array<[number, string]> = [
    [summary.fail, "fail"],
    [summary.muted, "muted fail"],
    [summary.error, "error"],
    [summary.notAssessed, "not assessed"],
    [summary.manual, "needs review"],
    [summary.pass, "pass"],
  ];
  return (
    <span className="text-[var(--text-xs)] text-[var(--fg)] tabular-nums">
      {parts.map(([n, label]) => `${n} ${label}`).join(" · ")}
    </span>
  );
}

export function EngineLabel({ engine, version }: { engine: string; version: string }) {
  if (!engine) return <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">Engine not reported</span>;
  return (
    <span className="text-[var(--text-xs)] text-[var(--fg-muted)] font-mono">
      {engine}
      {version ? ` ${version}` : ""}
    </span>
  );
}

export function ProgressBar({ value, label }: { value: number; label: string }) {
  return (
    <div className="flex flex-col gap-1">
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value}
        className="h-2 w-full max-w-md overflow-hidden rounded-full bg-[var(--border-subtle)]"
      >
        <div className="h-full bg-[var(--brand-primary)] transition-[width]" style={{ width: `${value}%` }} />
      </div>
      <span className="text-[var(--text-xs)] text-[var(--fg-muted)] tabular-nums">{value}%</span>
    </div>
  );
}
