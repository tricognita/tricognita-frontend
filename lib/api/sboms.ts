import { ApiError, apiGet, mfaNeeded } from "./client";
import { MAX_UPLOAD_BYTES, isObj, refusalText } from "./code-scans";

/**
 * Software bills of materials and their components (/api/code/sboms, /api/code/components). A component without a linked
 * vulnerability is not known to be safe: links come only from what Amazon Inspector reported in the connected accounts.
 */

export interface Sbom {
  id: string;
  source: string;
  name: string;
  format: string;
  format_version: string;
  generated: boolean;
  components: number;
  unread: number;
  notes: string[];
  created_by: string;
  created_at: string;
}

export interface ComponentVulnerability {
  finding_id: string;
  id: string;
  severity: string;
  resource: string;
  version: string;
  fixed_in: string;
  match: "same_version" | "other_version" | "unknown_version";
}

export interface SbomComponent {
  sbom_id: string;
  sbom_name: string;
  name: string;
  version: string;
  type: string;
  purl: string;
  ecosystem: string;
  license: string;
  vulnerabilities: ComponentVulnerability[];
}

export interface ComponentPage {
  components: SbomComponent[];
  total: number;
  more: boolean;
  vulnerability_data: { status: "available" | "NOT_ASSESSED"; findings: number; complete: boolean; as_of: string | null };
}

export const isSbom = (v: unknown): v is Sbom =>
  isObj(v) && typeof v.id === "string" && typeof v.name === "string" && typeof v.components === "number" && typeof v.unread === "number" && Array.isArray(v.notes);

export async function fetchSboms(): Promise<{ sboms: Sbom[]; more: boolean }> {
  const b = await apiGet<{ sboms?: unknown; more?: unknown }>("/api/code/sboms", "The list of software bills of materials");
  if (!Array.isArray(b.sboms) || !b.sboms.every(isSbom)) throw new Error("The list of software bills of materials is not readable.");
  return { sboms: b.sboms, more: b.more === true };
}

export interface ComponentFilter { q: string; sbom: string; vulnerable: boolean; offset: number }

export function componentsPath(f: ComponentFilter): string {
  const q = new URLSearchParams();
  if (f.q) q.set("q", f.q);
  if (f.sbom) q.set("sbom", f.sbom);
  if (f.vulnerable) q.set("vulnerable", "1");
  if (f.offset) q.set("offset", String(f.offset));
  return `/api/code/components${q.size ? `?${q}` : ""}`;
}

export const fetchComponents = (path: string): Promise<ComponentPage> => apiGet<ComponentPage>(path, "The list of components");

const REFUSALS: Record<string, string> = {
  invalid_name: "Give a name for what the file describes, such as an image or a repository.",
  invalid_document: "The file could not be read. It must be JSON, or one of the lock files listed.",
  unsupported_document: "This kind of file is not supported. Send CycloneDX 1.x or SPDX 2.x in JSON, or one of the lock files listed.",
  no_components: "The file lists no components, so there is nothing to keep.",
  too_many_components: "The file lists more than 20,000 components, which is more than we read.",
  one_file_expected: "The zip file must hold exactly one file.",
  daily_limit_reached: "Your organisation has reached the number of files for one day. Try again tomorrow.",
};

export async function submitSbom(name: string, file: File): Promise<Sbom> {
  if (file.size > MAX_UPLOAD_BYTES) throw new ApiError(413, "The file is larger than 1 MB. Send it in a zip file.", "payload_too_large");
  let res: Response;
  try {
    res = await fetch(`/api/code/sboms?${new URLSearchParams({ name, file: file.name })}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { Accept: "application/json", "Content-Type": "application/octet-stream" },
      body: file,
    });
  } catch (cause) {
    throw new ApiError(0, `The file could not be sent: ${String(cause)}`);
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const code = isObj(body) && typeof body.error === "string" ? body.error : undefined;
    if (code === "mfa_required") throw new ApiError(res.status, mfaNeeded("add a bill of materials"), code);
    if (res.status === 401 || res.status === 403) throw new ApiError(res.status, "Your role does not allow adding a bill of materials.", code);
    throw new ApiError(res.status, (code && REFUSALS[code]) || refusalText(code), code);
  }
  if (!isSbom(body)) throw new Error("The file was sent, but the answer could not be read. Look for it in the list.");
  return body;
}

const FORMAT: Record<string, string> = { cyclonedx: "CycloneDX", spdx: "SPDX", npm: "package-lock.json", go: "go.mod", pip: "requirements.txt" };
export const formatLabel = (s: Pick<Sbom, "format" | "generated">): string =>
  s.generated ? `Made from ${FORMAT[s.format] ?? s.format}` : FORMAT[s.format] ?? s.format;

/** What the vulnerability column can and cannot say. */
export function vulnerabilityNote(d: ComponentPage["vulnerability_data"]): string {
  if (d.status !== "available") {
    return "Vulnerabilities are not assessed: no account scan has imported package vulnerabilities from Amazon Inspector yet.";
  }
  const base = `Matched by name with ${d.findings} open package ${d.findings === 1 ? "vulnerability" : "vulnerabilities"} that Amazon Inspector reported in your accounts. A component without a match is not known to be safe.`;
  return d.complete ? base : `${base} Some of those reports do not name every package, so matches may be missing.`;
}

export const MATCH_LABEL: Record<ComponentVulnerability["match"], string> = {
  same_version: "same version",
  other_version: "another version",
  unknown_version: "version not known",
};
