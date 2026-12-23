import { callUpstream } from "@/lib/bff-upstream";
import { checkCreateBody, checkIdempotencyKey, checkListQuery, shapeScanList, upstreamValidators } from "@/lib/api/scans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 20;

// Extended scans (INTEGRATION_CONTRACT.md section 4). The tenant is the verified session's, minted into the JIT token by
// callUpstream; nothing from the browser names a tenant. Reads are open to every tenant role (scan:read); starting a scan
// is ADMIN or SECOPS (edge MUTATION_POLICY, and the Go API checks scan:write again). An API without scanning answers 404,
// which is relayed unchanged so the screen can say "not enabled on this environment".

/** GET /api/scans: the scan history, newest first. Only limit (1-100) and cursor are forwarded. */
export async function GET(req: Request): Promise<Response> {
  const q = checkListQuery(new URL(req.url).searchParams);
  return callUpstream({
    path: `/api/scans${q.ok && q.value ? `?${q.value}` : ""}`,
    timeoutMs: 10_000,
    precheck: () => (q.ok ? null : Response.json({ error: q.error }, { status: 400 })),
    validate: upstreamValidators.list,
    transform: (b, session) => shapeScanList(b, session.role),
  });
}

/**
 * POST /api/scans: queue one scan. The body is re-built from an allow-list, and the Idempotency-Key is required and
 * passed through, so a retried create returns the scan that was already queued instead of a second one.
 */
export async function POST(req: Request): Promise<Response> {
  const raw = await req.text();
  const body = checkCreateBody(raw);
  const idem = checkIdempotencyKey(req.headers.get("idempotency-key"));
  return callUpstream({
    path: "/api/scans",
    method: "POST",
    contentType: "application/json",
    body: body.ok ? body.value : "{}",
    timeoutMs: 15_000,
    headers: idem.ok ? { "Idempotency-Key": idem.value } : undefined,
    precheck: () =>
      !body.ok
        ? Response.json({ error: body.error }, { status: body.error === "payload_too_large" ? 413 : 400 })
        : !idem.ok
          ? Response.json({ error: idem.error }, { status: 400 })
          : null,
    validate: upstreamValidators.created,
  });
}
