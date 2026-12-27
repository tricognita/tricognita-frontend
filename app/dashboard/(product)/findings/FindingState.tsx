import { Badge, DateTime } from "@/lib/ui";
import { describeFindingState, type ApiFinding } from "@/lib/api/current-findings";

const TONE = { danger: "danger", success: "success", warning: "warning", neutral: "neutral" } as const;

/** Status badge plus its honest note: "Not assessed: <reason>", the exception expiry, or the fixed time. */
export function FindingState({ finding }: { finding: ApiFinding }) {
  const d = describeFindingState(finding);
  return (
    <div className="flex flex-col gap-1">
      <Badge intent={TONE[d.tone]} size="xs">
        {d.label}
      </Badge>
      {finding.status === "excepted" && finding.exception ? (
        <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">
          Exception expires <DateTime value={finding.exception.expiresAt} variant="absolute" />
        </span>
      ) : finding.status === "fixed" && finding.fixedAt ? (
        <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">
          Fixed <DateTime value={finding.fixedAt} variant="absolute" />
        </span>
      ) : d.note ? (
        <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">{d.note}</span>
      ) : null}
    </div>
  );
}

export function SeverityText({ severity }: { severity: string }) {
  const s = severity.toLowerCase();
  const intent = s === "critical" || s === "high" ? "danger" : s === "medium" ? "warning" : "neutral";
  return (
    <Badge intent={intent} size="xs">
      {s}
    </Badge>
  );
}
