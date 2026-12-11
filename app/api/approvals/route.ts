export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// /api/approvals is WITHDRAWN in the Go API (410: the old handlers listed and decided healing actions outside the
// tenant transaction and without recording the approver). Nothing is forwarded. Remediation approvals use the
// tenant-scoped flow: POST /api/remediation -> /api/remediation/{id}/approve -> /api/remediation/{id}/execute.
const WITHDRAWN = { error: "approvals_withdrawn", message: "Approvals moved to the remediation request flow." };

export async function GET(): Promise<Response> {
  return Response.json(WITHDRAWN, { status: 410 });
}

export async function POST(): Promise<Response> {
  return Response.json(WITHDRAWN, { status: 410 });
}
