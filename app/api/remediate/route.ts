export const dynamic = "force-dynamic";
import { cookies } from "next/headers";
import { verifySession, sessionCookieName } from "@/lib/auth";
import { secretOrError, GO_API } from "@/lib/jit-secret";
import { getJitToken, isJitSessionUnavailable } from "@/lib/jit-token";

// ─── INTENT GATE (CONSTRAINT-3) ───────────────────────────────────────────────
// Server-side intent map mirroring auto-remediation.ts REMEDIATION_TYPE_INTENT.
// Intent enforcement happens on BOTH the frontend BFF and the Go backend so that
// neither layer alone is a single point of bypass for MANUAL_ONLY protection.

const SECURITY_ENHANCING_TYPES = new Set([
  "REM-CT-001", // CloudTrail creation — audit blind-spot if reverted
  "REM-EC2-001", // IMDSv2 enforcement — SSRF vector if reverted
]);

const APPROVAL_FLOW_REQUIRED = {
  error: "approval_flow_required",
  message: "This remediation needs human approval. Request it from the finding (Remediation > Request fix), where a second person approves it.",
};

export async function POST(request: Request): Promise<Response> {
  const jar = await cookies();
  const sessionToken = jar.get(sessionCookieName())?.value;
  const session = await verifySession(sessionToken);
  const check = secretOrError();
  if (check instanceof Response) return check;
  if (!session) return Response.json({ error: "authentication_required" }, { status: 401 });

  // Parse optional body — legacy "Remediate All" calls send no body
  let spec: Record<string, unknown> | null = null;
  try {
    const text = await request.text();
    if (text.trim()) spec = JSON.parse(text);
  } catch {
    return Response.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  let token: string;
  try {
    token = await getJitToken({ sub: session.email, tenantId: session.tenantId, role: session.role, sat: session.sat, jti: session.jti, mfa: session.mfa === true });
  } catch (e) {
    if (isJitSessionUnavailable(e)) return Response.json({ error: "session_check_unavailable" }, { status: 503, headers: { "Retry-After": "5" } });
    throw e;
  }

  // ── Batch form: { specs: RemediationSpec[] } — fan out to single-spec routing ─
  if (spec && Array.isArray((spec as { specs?: unknown }).specs)) {
    const specs = (spec as { specs: Array<{ remediation_type: string; [k: string]: unknown }> }).specs;
    const results = await Promise.all(specs.map(async (s) => {
      // Security-enhancing types are never executed here and cannot be queued here (see APPROVAL_FLOW_REQUIRED):
      // reported as not done, never as queued.
      if (SECURITY_ENHANCING_TYPES.has(s.remediation_type)) {
        return { remediation_type: s.remediation_type, status: 409, error: APPROVAL_FLOW_REQUIRED.error, queued: false, ok: false };
      }
      try {
        const r = await fetch(`${GO_API}/api/remediate`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify(s),
        });
        return { remediation_type: s.remediation_type, status: r.status, queued: false, ok: r.ok };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return { remediation_type: s.remediation_type, error: msg, queued: false, ok: false };
      }
    }));
    const executed = results.filter(r => !("error" in r) && r.ok);
    const errors   = results.filter(r => "error" in r || !r.ok);
    // 207-style truth in one code: 200 only when every spec was accepted upstream; otherwise 502 with the split.
    return Response.json({ executed, queued: [], errors }, { status: errors.length === 0 ? 200 : 502 });
  }

  const remediationType = spec?.remediation_type as string | undefined;

  // ── CONSTRAINT-3: SECURITY_ENHANCING → never executed from this route ────────
  // These used to be POSTed to Go /api/approvals, which is WITHDRAWN (410: it listed and decided rows outside the
  // tenant transaction). The supported, tenant-scoped, human-approved flow is POST /api/remediation (controlId +
  // resourceUrn + action, resolved against this tenant's own assessment) -> approve by a different person ->
  // execute. This legacy spec has no controlId/resourceUrn, so it cannot be translated without guessing: refuse.
  if (remediationType && SECURITY_ENHANCING_TYPES.has(remediationType)) {
    return Response.json({ ...APPROVAL_FLOW_REQUIRED, remediation_type: remediationType, queued_for_approval: false }, { status: 409 });
  }

  // ── CONFIGURATION_FIX / HYGIENE → execute immediately ───────────────────────
  let upstream: globalThis.Response;
  try {
    upstream = await fetch(`${GO_API}/api/remediate`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(spec ? { "Content-Type": "application/json" } : {}),
      },
      ...(spec ? { body: JSON.stringify(spec) } : {}),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return Response.json({ error: `Go API unreachable: ${msg}` }, { status: 502 });
  }

  const body = await upstream.json().catch(() => ({ error: "upstream_non_json" }));
  return Response.json(body, { status: upstream.status });
}
