import { formatDueDate, type FindingOwnership } from "@/lib/api/finding-ownership";
import { slaLabel, type FindingSla } from "@/lib/api/finding-sla";
import { Badge } from "@/lib/ui";

const INTENT = { on_time: "neutral", due_soon: "warning", overdue: "danger", paused: "neutral", not_assessed: "warning" } as const;

/** When a finding is due and where it stands, in words. Without a status only a date set by hand is shown. */
export function FindingDue({ ownership, sla }: { ownership: FindingOwnership | null; sla: FindingSla | null }) {
  if (!sla) return <span>{formatDueDate(ownership?.due_date)}</span>;
  return (
    <span className="flex flex-col items-start gap-1">
      <span>{sla.dueDate ? formatDueDate(sla.dueDate) : "Due date unknown"}</span>
      <Badge intent={INTENT[sla.status]} size="sm">
        {slaLabel(sla)}
      </Badge>
      {sla.status === "not_assessed" ? (
        <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">The deadline could not be read.</span>
      ) : (
        <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">{sla.source === "manual" ? "Set by hand" : "From your deadlines"}</span>
      )}
    </span>
  );
}
