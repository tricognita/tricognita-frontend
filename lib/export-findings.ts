import type { Finding, Resource } from "@/lib/domain";
import { EXPORT_ATTRIBUTION } from "@/lib/attribution";

/**
 * AUD-27: on-demand export of the findings exactly as the Findings page holds them (no second source, so the file
 * matches the records shown). CSV cells that a spreadsheet would run as a formula (= + - @, tab, CR) are prefixed
 * with an apostrophe (OWASP CSV injection guidance).
 */
export const EXPORT_COLUMNS = [
  "id", "controlId", "title", "severity", "status", "resource", "region", "firstSeenAt", "lastSeenAt", "observed", "expected",
] as const;

type Row = Record<(typeof EXPORT_COLUMNS)[number], string>;

export function findingRows(findings: Finding[], resources: Resource[]): Row[] {
  const byId = new Map(resources.map((r) => [r.id, r]));
  return findings.map((f) => {
    const r = byId.get(f.resourceId);
    return {
      id: f.id, controlId: f.controlId, title: f.title, severity: f.severity, status: f.status,
      resource: r?.label ?? f.resourceId, region: r?.regionLabel ?? "",
      firstSeenAt: f.firstSeenAt, lastSeenAt: f.lastSeenAt, observed: f.observed ?? "", expected: f.expected ?? "",
    };
  });
}

export function csvCell(v: string): string {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(rows: Row[]): string {
  const lines = [EXPORT_COLUMNS.join(",")];
  for (const r of rows) lines.push(EXPORT_COLUMNS.map((c) => csvCell(r[c])).join(","));
  // Attribution is one trailing comment line ("# ..."), after every data row: the header and the data rows are unchanged, so
  // a parser reading by header sees the same records, and readers that skip "#" lines (pandas comment="#") see none extra.
  lines.push(`# ${EXPORT_ATTRIBUTION}`);
  return lines.join("\r\n") + "\r\n";
}

export function toJson(rows: Row[], exportedAt: string): string {
  return JSON.stringify({ exportedAt, count: rows.length, attribution: EXPORT_ATTRIBUTION, findings: rows }, null, 2);
}

/** Browser only: hand the text to the user as a file. */
export function download(text: string, filename: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
