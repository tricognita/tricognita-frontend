"use client";

import { useId, useState } from "react";
import { Button, DateTime } from "@/lib/ui";
import { useRemediationEvidence } from "@/lib/data/hooks";
import { evidenceTrailView } from "@/lib/api/remediation";

/** Who did what to one fix, and when. Read only once opened. */
export function EvidenceTrail({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const panel = useId();

  return (
    <div className="w-full min-w-0">
      <Button
        variant="ghost"
        size="sm"
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? "Hide evidence" : "Show evidence"}
      </Button>
      <div id={panel}>{open && <Events id={id} />}</div>
    </div>
  );
}

const words = (s: string) => s.replace(/^remediation_/, "").replaceAll("_", " ").toLowerCase();

function Events({ id }: { id: string }) {
  const query = useRemediationEvidence(id);
  const view = evidenceTrailView(query);

  if (view === "loading") {
    return (
      <p role="status" className="text-[var(--text-xs)] text-[var(--fg-muted)]">
        Loading evidence…
      </p>
    );
  }
  if (view === "error") {
    return (
      <p role="alert" className="text-[var(--text-xs)] text-[var(--intent-danger)] break-words">
        The evidence trail could not be loaded.{" "}
        <Button variant="ghost" size="sm" onClick={query.refresh}>
          Try again
        </Button>
      </p>
    );
  }
  if (view === "empty") {
    return <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">No evidence is recorded for this fix.</p>;
  }
  return (
    <ol className="flex flex-col gap-2 py-1">
      {query.data?.map((e) => (
        <li key={e.auditId} className="min-w-0 text-[var(--text-xs)] text-[var(--fg)] break-words">
          <span className="font-medium">{words(e.action)}</span> by {e.actor}, <DateTime value={e.at} variant="both" />
          {e.outcome && <> · outcome: {words(e.outcome)}</>}
          {e.verificationStatus && <> · check: {words(e.verificationStatus)}</>}
          {e.hash && (
            <>
              {" · hash "}
              <code className="font-mono text-[var(--fg-muted)]">{e.hash.slice(0, 12)}</code>
            </>
          )}
        </li>
      ))}
    </ol>
  );
}
