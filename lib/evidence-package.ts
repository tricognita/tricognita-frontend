import type { FrameworkId } from "@/lib/domain";

/**
 * Auditor evidence package (API/compliance_evidence_package.go).
 *
 *   GET /api/compliance/evidence-package?framework=<built-in or custom id>
 */

export const EVIDENCE_PACKAGE_PATH = "/api/compliance/evidence-package";
export const EVIDENCE_PACKAGE_MAX_PARAM_LEN = 128;

export interface FrameworkOption {
  id: string;
  label: string;
}

/** Matches FrameworkId in lib/domain/entities.ts and lib/api/adapters/control.ts. */
export const BUILTIN_FRAMEWORK_OPTIONS: ReadonlyArray<FrameworkOption> = [
  { id: "SOC2", label: "SOC 2" },
  { id: "ISO27001", label: "ISO 27001" },
  { id: "PCI_DSS", label: "PCI DSS" },
  { id: "NIST", label: "NIST" },
  { id: "CIS_AWS", label: "CIS AWS" },
  { id: "CIS_AZURE", label: "CIS Azure" },
  { id: "AWS_FSBP", label: "AWS FSBP" },
  { id: "MCSB", label: "Microsoft Cloud Security Benchmark" },
  { id: "DPDP", label: "DPDP" },
  { id: "RBI", label: "RBI" },
] satisfies ReadonlyArray<{ id: FrameworkId; label: string }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BUILTIN_ID = /^[A-Za-z0-9._-]+$/;

export type FrameworkParamCheck =
  | { ok: true; value: string }
  | { ok: false; error: "framework_required" | "invalid_framework"; message: string };

export function validateEvidencePackageFramework(raw: string | null | undefined): FrameworkParamCheck {
  const value = (raw ?? "").trim();
  if (!value) {
    return { ok: false, error: "framework_required", message: "Choose a framework before downloading." };
  }
  if (
    [...value].length > EVIDENCE_PACKAGE_MAX_PARAM_LEN ||
    value.includes("\0") ||
    (!UUID.test(value) && !BUILTIN_ID.test(value))
  ) {
    return { ok: false, error: "invalid_framework", message: "That framework identifier is not valid." };
  }
  return { ok: true, value };
}

export function evidencePackageHref(framework: string): string {
  return `${EVIDENCE_PACKAGE_PATH}?framework=${encodeURIComponent(framework.trim())}`;
}

export function safeFilenameSlug(s: string): string {
  let out = "";
  for (let i = 0; i < s.length && out.length < 64; i++) {
    const c = s[i];
    if ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c === "-" || c === "_") {
      out += c;
    }
  }
  return out || "framework";
}

export function evidencePackageFallbackName(framework: string): string {
  return `evidence-package-${safeFilenameSlug(framework)}.zip`;
}

export function safeFilenameFromDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const match = /filename="?([A-Za-z0-9._-]{1,128})"?/i.exec(header);
  const name = match?.[1];
  if (!name || name === "." || name === "..") return fallback;
  return name;
}
