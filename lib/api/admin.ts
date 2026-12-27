import type { AlertRouteConfigValue, AlertRouteType } from "@/lib/domain/alert-route-types";
import { apiGet, apiSend, ApiError } from "./client";

/** Alert routes and users, through the BFF. Nothing here invents a result. */

export interface AlertRouteRow {
  id: string;
  name: string;
  routeType: string;
  minSeverity: string;
  /** Host only: the full delivery URL is a credential in practice and is never shown. */
  destination: string;
  enabled: boolean;
  createdAt: string;
  /** Jira only: true when the API reports a saved assignee map (entries are masked and never returned). */
  assigneeMapSaved?: boolean;
  /** ServiceNow only: true when new incidents may be assigned to the owner's e-mail. */
  assignByEmail?: boolean;
}

export async function fetchAlertRoutes(): Promise<AlertRouteRow[]> {
  const b = await apiGet<{ routes: Array<Record<string, unknown>> }>("/api/alert-routes", "alert routes");
  return (b.routes ?? []).map((r) => ({
    id: String(r.id),
    name: String(r.name ?? ""),
    routeType: String(r.route_type ?? ""),
    minSeverity: String(r.min_severity ?? ""),
    destination: typeof r.destination === "string" && r.destination ? r.destination : "—",
    enabled: r.enabled === true,
    createdAt: String(r.created_at ?? ""),
    assigneeMapSaved: r.assignee_map_saved === true,
    assignByEmail: typeof r.assign_by_email === "boolean" ? r.assign_by_email : undefined,
  }));
}

export const createAlertRoute = (input: {
  name: string;
  route_type: AlertRouteType;
  min_severity: string;
  config: Record<string, AlertRouteConfigValue>;
}) => apiSend<{ id: string }>("POST", "/api/alert-routes", "add this alert route", input);
export const setAlertRouteEnabled = (id: string, enabled: boolean) =>
  apiSend<{ status: string }>("PATCH", `/api/alert-routes/${encodeURIComponent(id)}`, "update this alert route", { enabled });
export const deleteAlertRoute = (id: string) =>
  apiSend<{ status: string }>("DELETE", `/api/alert-routes/${encodeURIComponent(id)}`, "delete this alert route");

/** API keys. Metadata only: the secret exists in exactly one response, the one that creates or rotates the key. */
export type ApiKeyScope = "scan:read" | "audit:read" | "alert:read" | "scan:write";

export interface ApiKeyRow {
  id: string;
  name: string;
  /** First characters of the key, enough to recognise it. Not the secret. */
  prefix: string;
  scopes: string[];
  createdBy: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  /** A new key replaced it; it works until expiresAt. */
  rotated: boolean;
}

export async function fetchApiKeys(): Promise<ApiKeyRow[]> {
  const b = await apiGet<{ keys: Array<Record<string, unknown>> }>("/api/api-keys", "API keys");
  return (b.keys ?? []).map((k) => ({
    id: String(k.id),
    name: String(k.name ?? ""),
    prefix: String(k.key_prefix ?? ""),
    scopes: Array.isArray(k.scopes) ? k.scopes.map(String) : [],
    createdBy: typeof k.created_by === "string" ? k.created_by : "",
    createdAt: String(k.created_at ?? ""),
    lastUsedAt: typeof k.last_used_at === "string" ? k.last_used_at : null,
    expiresAt: typeof k.expires_at === "string" ? k.expires_at : null,
    rotated: k.rotated === true,
  }));
}

/**
 * AUD-9: one create, however many attempts. Every attempt carries the same Idempotency-Key, so when an attempt
 * times out after the API has already made the key, the retry is handed that same key instead of a second one
 * being minted, and the user ends up holding the value of the key that exists.
 */
export async function createApiKey(
  input: { name: string; scopes: ApiKeyScope[]; expiry_days: number },
  opts: { attempts?: number; sleep?: (ms: number) => Promise<void>; idempotencyKey?: string } = {},
): Promise<{ id: string; key: string }> {
  const idem = opts.idempotencyKey ?? `ak-${globalThis.crypto.randomUUID()}`;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const attempts = opts.attempts ?? 4;
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await sleep(2_000 * i);
    try {
      return await apiSend<{ id: string; key: string }>("POST", "/api/api-keys", "create this API key", input, {
        "Idempotency-Key": idem,
      });
    } catch (e) {
      last = e;
      // Retry only when the outcome is unknown (unreachable, timeout, 5xx) or the first attempt is still running (409).
      const retryable = e instanceof ApiError && (e.status === 0 || e.status === 409 || e.status >= 500);
      if (!retryable) throw e;
    }
  }
  throw last;
}
export const revokeApiKey = (id: string) =>
  apiSend<{ status: string }>("DELETE", `/api/api-keys/${encodeURIComponent(id)}`, "revoke this API key");

/** Where a key stands today, from its dates alone. Revoked keys are not listed: they stop working at once. */
export function apiKeyStatus(k: Pick<ApiKeyRow, "expiresAt">, now: number = Date.now()): "active" | "expiring" | "expired" {
  if (!k.expiresAt) return "active";
  const left = Date.parse(k.expiresAt) - now;
  if (left <= 0) return "expired";
  return left < 7 * 24 * 3600 * 1000 ? "expiring" : "active";
}

export interface UserRow {
  id: string;
  email: string;
  name: string;
  role: string;
  status: string;
  mfaEnabled: boolean;
  mustReset: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export async function fetchUsers(): Promise<UserRow[]> {
  const b = await apiGet<{ users: UserRow[] }>("/api/auth/users", "users");
  // A success status with an unexpected body must show the error state, not crash the list with a TypeError on .map.
  if (!b || !Array.isArray(b.users)) throw new ApiError(502, "The user list came back in an unexpected shape. Nothing was changed.");
  return b.users;
}
export interface InvitationOutcome {
  status: "sent" | "failed" | "not_configured";
  reason?: string;
  link?: string;
}
export const inviteUser = (input: { email: string; name: string; role: string }) =>
  apiSend<{ user: UserRow; invitation?: InvitationOutcome }>("POST", "/api/auth/users", "invite this user", input);
export const changeUserRole = (id: string, role: string) =>
  apiSend<{ user: UserRow }>("PUT", `/api/auth/users/${encodeURIComponent(id)}`, "change this user's role", { role });
export const setUserStatus = (id: string, status: "active" | "deactivated") =>
  apiSend<{ user: UserRow }>("PUT", `/api/auth/users/${encodeURIComponent(id)}`, "change this user's status", { status });
export const removeUser = (id: string) =>
  apiSend<{ deleted: boolean }>("DELETE", `/api/auth/users/${encodeURIComponent(id)}`, "remove this user");
export const setTemporaryPassword = (userId: string, tempPassword: string) =>
  apiSend<{ mustReset: boolean }>("POST", "/api/auth/admin-reset-password", "set a temporary password", { userId, tempPassword });

/** Removes ANOTHER user's authenticator. `confirm` must be that user's email; the server re-checks it. */
export const resetUserMfa = (userId: string, confirm: string) =>
  apiSend<{ ok: boolean; auditRecorded: boolean }>("POST", "/api/auth/admin-reset-mfa", "remove this user's authenticator", { userId, confirm });

/** Forgets a user's link to the identity provider; they link again at their next single sign-on. */
export async function resetSsoLink(userId: string): Promise<void> {
  try {
    await apiSend<{ ok: boolean }>("DELETE", `/api/sso/links/${encodeURIComponent(userId)}`, "reset this user's single sign-on link");
  } catch (e) {
    if (!(e instanceof ApiError) || e.status === 401 || e.status === 403) throw e;
    throw new ApiError(
      e.status,
      e.status === 404
        ? "Not reset: the user was not found, or single sign-on is not available here."
        : "The reset could not be confirmed. Try again in a moment.",
      e.code,
    );
  }
}
