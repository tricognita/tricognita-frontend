import { evidencePackageFallbackName, evidencePackageHref, safeFilenameFromDisposition, validateEvidencePackageFramework } from "@/lib/evidence-package";
import { tryRefreshOnce } from "@/lib/session-refresh";
import { ApiError, isAbortError } from "./client";
import { gatedFetch } from "./retry-gate";

/** Browser side of the auditor package; names and checks shared with the server route are in lib/evidence-package.ts. */
export * from "@/lib/evidence-package";

export interface EvidencePackageDownload {
  blob: Blob;
  filename: string;
}

export function evidencePackageErrorText(e: unknown): string {
  const code = e instanceof ApiError ? (e.code ?? "") : "";
  const status = e instanceof ApiError ? e.status : 0;

  if (code === "framework_required") return "Choose a framework before downloading.";
  if (code === "invalid_framework") return "That framework name is not valid. Choose one from the list.";
  if (code === "framework_not_found" || status === 404) {
    return "This framework was not found. It may have been deleted or may have no mapped controls yet.";
  }
  if (code === "evidence_read_failed") {
    return "Evidence records could not be read, so the package was not created. Try again shortly.";
  }
  if (code === "audit_unavailable" || status === 503) {
    return "The audit log is unavailable right now, so downloads are paused. Try again shortly.";
  }
  if (code === "mfa_required") return "Sign in with your authenticator code to download this package.";
  if (code === "custom_role_refused" || code === "custom_role_unavailable" || code === "module_not_permitted" || status === 401 || status === 403) {
    return "You do not have permission to download the auditor package.";
  }
  if (status === 429) return "Too many requests. Wait a moment and try again.";
  if (status === 502 || status === 504) return "The API did not send a complete ZIP file. Nothing was downloaded.";
  return "The auditor package could not be downloaded. Try again shortly.";
}

/**
 * Downloads the auditor package ZIP through the streaming BFF route.
 * Uses single-flight 401 refresh (never on 403) so an expired access cookie does not save a JSON error.
 */
export async function downloadEvidencePackage(framework: string): Promise<EvidencePackageDownload> {
  const check = validateEvidencePackageFramework(framework);
  if (!check.ok) throw new ApiError(400, check.message, check.error);

  const href = evidencePackageHref(check.value);
  let res: Response;
  try {
    res = await gatedFetch(href, { credentials: "same-origin" });
    if (res.status === 401 && (await tryRefreshOnce())) {
      res = await gatedFetch(href, { credentials: "same-origin" });
    }
  } catch (cause) {
    if (isAbortError(cause)) throw cause;
    throw new ApiError(0, `The auditor package could not be reached: ${String(cause)}`);
  }

  if (!res.ok) {
    let code: string | undefined;
    let message = `Download failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: unknown; message?: unknown };
      if (typeof body.error === "string") code = body.error;
      if (typeof body.message === "string") message = body.message;
    } catch {
      // Non-JSON refusal still surfaces as an error.
    }
    throw new ApiError(res.status, message, code);
  }

  const contentType = (res.headers?.get?.("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (contentType !== "application/zip") {
    throw new ApiError(502, "The server did not return a ZIP file. Nothing was downloaded.", "backend_incomplete");
  }

  const blob = await res.blob();
  if (blob.size === 0) {
    throw new ApiError(502, "The downloaded ZIP file was empty. Nothing was saved.", "backend_incomplete");
  }

  const filename = safeFilenameFromDisposition(
    res.headers?.get?.("content-disposition") ?? null,
    evidencePackageFallbackName(check.value),
  );
  return { blob, filename };
}

/** Browser only: saves a binary Blob as a file download. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
