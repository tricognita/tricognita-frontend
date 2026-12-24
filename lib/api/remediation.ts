import { ApiError, apiGet, apiPost, mfaNeeded } from "@/lib/api/client";
import { canDo } from "@/lib/rbac";
import type { Role } from "@/lib/auth";
import type { RemediationEvidenceEventDTO } from "@/lib/api/dto/remediation-governance";
import type { RemediationActionDTO, RemediationDTO } from "@/lib/api/dto/remediation";
import {
  toRemediation,
  toRemediationOffer,
  type RemediationOffer,
} from "@/lib/api/adapters/remediation";
import type { Remediation } from "@/lib/domain";

/**
 * The bounded remediation API, as the product sees it.
 *
 * Every function names an operation the backend already implements. There is no
 * generic mutation here and nothing that lets a caller describe a cloud change:
 * a request names a control, a resource and an allow-listed action, and the
 * backend resolves the account, region and target from the tenant's own
 * assessment records.
 */

export async function fetchRemediations(): Promise<Remediation[]> {
  const body = await apiGet<{ remediations: RemediationDTO[] }>("/api/remediation", "remediations");
  return (body.remediations ?? []).map(toRemediation);
}

export async function fetchRemediationOffers(controlId?: string): Promise<RemediationOffer[]> {
  const qs = controlId ? `?control=${encodeURIComponent(controlId)}` : "";
  const body = await apiGet<{ actions: RemediationActionDTO[] }>(
    `/api/remediation/actions${qs}`,
    "remediation actions",
  );
  return (body.actions ?? []).map(toRemediationOffer);
}

export interface RemediationRequestInput {
  controlId: string;
  resourceUrn: string;
  action: string;
  params?: Record<string, string>;
}

export async function requestRemediation(input: RemediationRequestInput): Promise<{ id: string }> {
  return apiPost<{ id: string }>("/api/remediation", "request a fix", input);
}

/** A decision whose refusal keeps the server's reason: "you cannot approve your own request" must reach the reader. */
async function postDecision<T>(path: string, what: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: "{}",
    });
  } catch (cause) {
    throw new ApiError(0, `${what} could not be reached: ${String(cause)}`);
  }
  const body = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
  if ((res.status === 401 || res.status === 403) && body?.error === "mfa_required") throw new ApiError(res.status, mfaNeeded(what), body.error);
  if (!res.ok) throw new ApiError(res.status, body?.message ?? body?.error ?? `${what} failed (${res.status})`);
  if (!body) throw new ApiError(res.status, `${what}: the response could not be read, so the result is unknown`);
  return body as T;
}

export async function approveRemediation(
  id: string,
): Promise<{ id: string; state: string; approvals?: number; approvalsRequired?: number }> {
  return postDecision(`/api/remediation/${encodeURIComponent(id)}/approve`, "approve a fix");
}

/** Asks for a rollback. It creates a NEW request that needs its own approval; nothing is restored by this call. */
export async function requestRemediationRollback(id: string): Promise<{ id: string }> {
  return postDecision(`/api/remediation/${encodeURIComponent(id)}/rollback`, "request a rollback");
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isRemediationId = (id: string): boolean => UUID.test(id);

export type RollbackPlan = { ok: true; path: string } | { ok: false; status: number; error: string };

/** What the BFF does with POST /api/remediation/{id}/rollback: role, then id, then upstream. */
export function planRemediationRollback(role: string | null | undefined, id: string): RollbackPlan {
  if (!canDo(role as Role, "approveRemediation")) return { ok: false, status: 403, error: "forbidden" };
  if (!isRemediationId(id)) return { ok: false, status: 404, error: "not_found" };
  return { ok: true, path: `/api/remediation/${id}/rollback` };
}

/** Throws on anything but a list: a failed read must never look like a fix with no evidence. */
export async function fetchRemediationEvidence(id: string): Promise<RemediationEvidenceEventDTO[]> {
  const body = await apiGet<{ events?: unknown }>(
    `/api/remediation/${encodeURIComponent(id)}/evidence`,
    "the evidence trail",
  );
  if (!Array.isArray(body.events)) throw new ApiError(502, "the evidence trail could not be loaded");
  return body.events as RemediationEvidenceEventDTO[];
}

export function evidenceTrailView(q: {
  data?: unknown[];
  isLoading: boolean;
  error?: Error;
  unavailable?: boolean;
}): "error" | "loading" | "empty" | "events" {
  if (q.error || q.unavailable) return "error";
  if (!q.data) return "loading";
  return q.data.length === 0 ? "empty" : "events";
}

export async function rejectRemediation(id: string, reason: string): Promise<{ id: string; state: string }> {
  return apiPost(`/api/remediation/${encodeURIComponent(id)}/reject`, "reject a fix", { reason });
}

export async function executeRemediation(id: string): Promise<Remediation> {
  const dto = await apiPost<RemediationDTO>(
    `/api/remediation/${encodeURIComponent(id)}/execute`,
    "apply a fix",
  );
  return toRemediation(dto);
}

/** What a refusal to switch a fix on or off means, in the words the administrator needs. */
export function fixSwitchProblem(status: number, error: string | undefined): string {
  if (status === 403 && error === "mfa_required") {
    return "Switching a fix on or off needs a sign-in that used your authenticator code. Sign out, sign in again with the code, and retry.";
  }
  if (status === 403) return "Only an administrator of your organisation can switch a fix on or off.";
  if (status === 409) return "This fix has not been validated for use yet, so it cannot be switched on.";
  if (status === 404) return "That fix does not exist.";
  return `The change was not made (${error ?? status}). Nothing was switched.`;
}

/** Switch one automated fix on or off for the signed-in administrator's organisation. Throws with a plain reason. */
export async function setFixEnabled(action: string, enabled: boolean): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`/api/remediation/actions/${encodeURIComponent(action)}`, {
      method: enabled ? "PUT" : "DELETE",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
  } catch {
    throw new Error("The request could not be sent, so nothing was switched.");
  }
  if (!res.ok) {
    let error: string | undefined;
    try {
      error = ((await res.json()) as { error?: string }).error;
    } catch {
      // a non-JSON refusal is still a refusal
    }
    throw new Error(fixSwitchProblem(res.status, error));
  }
  const b = (await res.json().catch(() => null)) as { enabled?: boolean } | null;
  if (b?.enabled !== enabled) throw new Error("The change was not confirmed, so the current state is unknown. Reload to see it.");
}

/** A rollback answer without the new request's id is not a success that can be shown. */
export function validateNewRequestId(body: unknown): string | null {
  const id = (body as { id?: unknown } | null)?.id;
  return typeof id === "string" && id.trim() !== "" ? null : "missing new request id";
}
