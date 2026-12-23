import type { Exception, ExceptionState } from "@/lib/domain";
import { ApiError } from "@/lib/api/client";
import { NotImplementedError } from "@/lib/data/types";

/**
 * Risk exceptions through the BFF (ADR-002). Nothing here names a tenant or an actor: the BFF takes both from
 * the session. Create carries an Idempotency-Key so a retried submit cannot record the exception twice.
 */

export interface ExceptionDTO {
  id: string;
  controlId: string;
  resourceIds: string[] | null;
  reason: string;
  owner: string;
  requestedBy: string;
  createdAt: string;
  expiresAt: string;
  state: string;
  approvedBy?: string;
  approvedAt?: string;
  revokedBy?: string;
  revokedAt?: string;
}

export interface ExceptionInput {
  controlId: string;
  /** Opaque resource ids from the product; empty means the whole control. */
  resourceIds?: string[];
  reason: string;
  /** RFC 3339, at most 180 days ahead. */
  expiresAt: string;
}

const STATES: ReadonlySet<string> = new Set<ExceptionState>(["PENDING", "ACTIVE", "EXPIRED", "REVOKED"]);

export function toException(dto: ExceptionDTO): Exception {
  // An unknown state is a contract break, not something to guess at: showing it as ACTIVE would claim risk is accepted.
  if (!STATES.has(dto.state)) throw new ApiError(502, `exceptions: unknown state "${dto.state}"`);
  return {
    id: dto.id,
    controlId: dto.controlId,
    resourceIds: dto.resourceIds ?? [],
    reason: dto.reason,
    owner: dto.owner,
    requestedBy: dto.requestedBy,
    createdAt: dto.createdAt,
    expiresAt: dto.expiresAt,
    state: dto.state as ExceptionState,
    approvedBy: dto.approvedBy || undefined,
    approvedAt: dto.approvedAt || undefined,
    revokedBy: dto.revokedBy || undefined,
    revokedAt: dto.revokedAt || undefined,
  };
}

async function send(method: string, path: string, capability: string, body?: unknown, idempotencyKey?: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (cause) {
    throw new ApiError(0, `${capability} could not be reached: ${String(cause)}`);
  }
  if (!res.ok) {
    if (method === "GET" && (res.status === 404 || res.status === 501)) throw new NotImplementedError(capability);
    let detail = `${res.status}`;
    try {
      const b = (await res.json()) as { error?: string; message?: string };
      detail = b.message ?? b.error ?? detail;
    } catch {
      // A non-JSON error body is still an error.
    }
    // The server's own words (for example "the requester cannot approve their own exception") are shown as given.
    throw new ApiError(res.status, res.status === 401 || res.status === 403 ? `not authorised to ${capability}` : detail);
  }
  try {
    return await res.json();
  } catch {
    throw new ApiError(res.status, `${capability}: the response could not be read, so the result is unknown`);
  }
}

export async function fetchExceptions(): Promise<Exception[]> {
  const body = await send("GET", "/api/exceptions", "exceptions");
  if (!Array.isArray(body)) throw new ApiError(502, "exceptions could not be loaded: unexpected response");
  return (body as ExceptionDTO[]).map(toException);
}

export async function createException(input: ExceptionInput, idempotencyKey: string): Promise<Exception> {
  const body = { controlId: input.controlId, resourceIds: input.resourceIds ?? [], reason: input.reason.trim(), expiresAt: input.expiresAt };
  return toException((await send("POST", "/api/exceptions", "record the exception", body, idempotencyKey)) as ExceptionDTO);
}

export async function approveException(id: string): Promise<Exception> {
  return toException((await send("POST", `/api/exceptions/${encodeURIComponent(id)}/approve`, "approve the exception", {})) as ExceptionDTO);
}

export async function revokeException(id: string): Promise<Exception> {
  return toException((await send("DELETE", `/api/exceptions/${encodeURIComponent(id)}`, "revoke the exception")) as ExceptionDTO);
}
