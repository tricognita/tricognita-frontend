/** Browser side of SCIM provisioning: the wire shapes and the words for each refusal. */
import { NotImplementedError } from "@/lib/data/types";
import { ApiError } from "./client";

export interface ScimToken {
  id: string;
  name: string;
  createdBy: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface ScimGroup {
  id: string;
  displayName: string;
  role: string | null;
  memberCount: number;
}

export const SCIM_ROLES = [
  { value: "VIEWER", label: "Viewer" },
  { value: "AUDITOR", label: "Auditor" },
  { value: "SECOPS", label: "SecOps" },
  { value: "ADMIN", label: "Administrator" },
];

/** The choices for a group; a role set elsewhere that is not offered here stays visible. */
export const scimRoleOptions = (current: string | null) =>
  !current || SCIM_ROLES.some((r) => r.value === current) ? SCIM_ROLES : [...SCIM_ROLES, { value: current, label: current }];

type Wire = Record<string, unknown>;
const orNull = (v: unknown) => (typeof v === "string" ? v : null);

function list(body: unknown, key: string, label: string, required: string): Wire[] {
  const items = (body as Wire | null)?.[key];
  if (!Array.isArray(items) || !items.every((i) => typeof i?.id === "string" && typeof i?.[required] === "string")) {
    throw new Error(`The ${label} could not be read.`);
  }
  return items;
}

export function parseScimTokens(body: unknown): ScimToken[] {
  return list(body, "tokens", "tokens", "name").map((t) => ({
    id: String(t.id),
    name: String(t.name),
    createdBy: String(t.created_by ?? ""),
    createdAt: String(t.created_at ?? ""),
    lastUsedAt: orNull(t.last_used_at),
    revokedAt: orNull(t.revoked_at),
  }));
}

export function parseScimGroups(body: unknown): ScimGroup[] {
  return list(body, "groups", "groups", "display_name").map((g) => ({
    id: String(g.id),
    displayName: String(g.display_name),
    role: orNull(g.role),
    memberCount: Number(g.member_count ?? 0),
  }));
}

export function parseNewScimToken(body: unknown): string {
  const token = (body as Wire | null)?.token;
  if (typeof token !== "string" || !token) throw new Error("The new token could not be read.");
  return token;
}

/** The address entered at the identity provider; null when the public API address is not configured. */
export const scimBaseUrl = (apiBaseUrl: string | null) => (apiBaseUrl ? `${apiBaseUrl}/scim/v2` : null);

const NOT_AVAILABLE = "User provisioning is not available on this deployment yet.";

const SENTENCES: Record<string, string> = {
  scim_not_available: NOT_AVAILABLE,
  last_admin: "This change would remove the last administrator of the organisation, so it was not made.",
  invalid_role: "That role was not accepted.",
  invalid_name: "Enter a name of up to 100 characters.",
  not_found: "That item no longer exists. Reload the page to see the current list.",
  organisation_admin_only: "Only an administrator of the organisation can manage user provisioning.",
  mfa_required: "Managing user provisioning needs two-step verification on your current sign-in. Set it up under Account security, then sign in again.",
  scim_not_available_for_platform: "User provisioning is not available for this organisation.",
};

export function scimError(e: unknown): string {
  if (e instanceof NotImplementedError) return NOT_AVAILABLE;
  const known = e instanceof ApiError && e.code ? SENTENCES[e.code] : undefined;
  return known ?? "The provisioning service could not complete this. Reload the page to check what was saved, then try again.";
}
