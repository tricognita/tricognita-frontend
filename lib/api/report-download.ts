import { ApiError, isAbortError } from "./client";
import { gatedFetch } from "./retry-gate";
import { guardCsv } from "./scans";
import { tryRefreshOnce } from "@/lib/session-refresh";

export interface ReportDownload {
  text: string;
  filename: string;
  type: string;
}

function filenameFromDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const match = /filename="?([A-Za-z0-9._-]+)"?/i.exec(header);
  return match?.[1] || fallback;
}

/**
 * Fetch a stored report download with single-flight 401 session refresh so an
 * expired 15-minute access cookie refreshes cleanly instead of saving a 401 JSON body.
 */
export async function downloadReport(href: string, format: "csv" | "json"): Promise<ReportDownload> {
  let res: Response;
  try {
    res = await gatedFetch(href, { credentials: "same-origin" });
    if (res.status === 401 && (await tryRefreshOnce())) {
      res = await gatedFetch(href, { credentials: "same-origin" });
    }
  } catch (cause) {
    if (isAbortError(cause)) throw cause;
    throw new ApiError(0, `the report download could not be reached: ${String(cause)}`);
  }
  if (res.status === 404 || res.status === 501) throw new ApiError(404, "this report is not available to download");
  if (res.status === 401 || res.status === 403) throw new ApiError(res.status, "not authorised to download this report");
  if (!res.ok) throw new ApiError(res.status, `the download failed (${res.status})`);
  const raw = await res.text();
  if (raw.trim() === "") throw new ApiError(502, "the report was empty, so nothing was downloaded");
  const stamp = new Date().toISOString().slice(0, 10);
  const fallbackName = `tricognita-report-${stamp}.${format}`;
  const filename = filenameFromDisposition(res.headers?.get?.("content-disposition") ?? null, fallbackName);
  if (format === "csv") {
    return { text: guardCsv(raw), filename, type: "text/csv;charset=utf-8" };
  }
  try {
    JSON.parse(raw);
  } catch {
    throw new ApiError(502, "the report could not be read, so nothing was downloaded");
  }
  return { text: raw, filename, type: "application/json" };
}
