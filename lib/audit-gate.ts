/**
 * lib/audit-gate: the BFF's fail-closed audit step for privileged changes.
 *
 * Policy: a privileged action's audit record is saved BEFORE the change. The BFF
 * calls POST /api/audit/client-event first and performs the change only when the Go API answers 202. Any other
 * answer (503 audit_unavailable, 4xx, 5xx, network failure, timeout) means: do not change anything, tell the
 * caller plainly. Protective and ordinary events keep using the best-effort recordServerAuditEvent.
 *
 * No imports on purpose: this file is unit-tested directly.
 */

export interface AuditGateDeps {
  fetch: (url: string, init: RequestInit) => Promise<{ status: number; json?: () => Promise<unknown> }>;
  goApi: string;
}

export type AuditGateResult = { ok: true } | { ok: false; reason: string };

/** ok only on exactly 202: the Go API's "recorded" answer. A 200 from some proxy is not proof of a record. */
export async function requireAuditEvent(
  row: unknown,
  token: string,
  requestId: string,
  deps: AuditGateDeps,
): Promise<AuditGateResult> {
  try {
    const res = await deps.fetch(`${deps.goApi}/api/audit/client-event`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "X-Request-ID": requestId,
      },
      // mandatory: Go must write the record durably or answer 503; it never spools it.
      body: JSON.stringify({ ...(row as object), mandatory: true }),
      signal: AbortSignal.timeout(5000),
    });
    if (res.status === 202) return { ok: true };
    const code = res.status === 403 ? ((await res.json?.().catch(() => null)) as { error?: unknown } | null)?.error : undefined;
    return { ok: false, reason: code === "mfa_required" || code === "tenant_suspended" ? code : `upstream_status_${res.status}` };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "unreachable" };
  }
}

/** The answer for a refused privileged change: says plainly that nothing was done. */
export function auditUnavailableResponse(requestId = ""): Response {
  return Response.json(
    {
      error: "audit_unavailable",
      message: "The action was not performed because its audit record could not be saved. Try again later.",
    },
    { status: 503, headers: requestId ? { "X-Request-ID": requestId } : undefined },
  );
}
