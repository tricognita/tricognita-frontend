"use client";

import { useState } from "react";
import { Button } from "@/lib/ui";
import { isReportDownloadable, type Report } from "@/lib/domain";
import { reportDownloadHref } from "@/lib/api/reports";
import { downloadReport } from "@/lib/api/report-download";
import { download } from "@/lib/export-findings";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";

/**
 * ExportAction — an honest button.
 *
 * A report that has a document behind it offers that document, as CSV (opens in a spreadsheet) and as
 * JSON (the stored record itself, with its hash and signature status). Interactive clicks fetch with
 * single-flight 401 session refresh so an expired 15-minute cookie never saves a 401 JSON body.
 */
const LINK =
  "inline-flex items-center rounded-[var(--radius-tight)] border border-[var(--border-default)] px-2.5 py-1.5 text-[var(--text-xs)] text-[var(--fg)] hover:bg-[var(--surface-raised)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]";

export function ExportAction({ report }: { report: Report }) {
  const { role } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!canDo(role, "exportReports")) return null;

  async function handleClick(e: React.MouseEvent<HTMLAnchorElement>, href: string, format: "csv" | "json") {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const f = await downloadReport(href, format);
      download(f.text, f.filename, f.type);
    } catch (err) {
      setError(`Nothing was downloaded. ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  }

  if (isReportDownloadable(report)) {
    const csv = reportDownloadHref(report, "csv");
    const json = reportDownloadHref(report, "json");
    return (
      <div className="flex flex-col items-end gap-1">
        <div className="flex flex-wrap items-center gap-2" aria-label="Export this report">
          {csv && report.formats.includes("CSV") && (
            <a className={LINK} href={csv} download aria-disabled={busy || undefined} onClick={(e) => void handleClick(e, csv, "csv")}>
              Download CSV
            </a>
          )}
          {json && report.formats.includes("JSON") && (
            <a className={LINK} href={json} download aria-disabled={busy || undefined} onClick={(e) => void handleClick(e, json, "json")}>
              Download JSON
            </a>
          )}
        </div>
        {error && (
          <p role="alert" className="text-[var(--text-xs)] text-[var(--fg)] break-words">
            {error}
          </p>
        )}
      </div>
    );
  }

  const reason =
    report.state === "GENERATING"
      ? "This document is still being produced."
      : report.state === "FAILED"
        ? "This document was not produced, so there is nothing to export."
        : "No document is available for this period.";

  return (
    <Button variant="secondary" size="sm" disabled title={reason}>
      Export
    </Button>
  );
}
