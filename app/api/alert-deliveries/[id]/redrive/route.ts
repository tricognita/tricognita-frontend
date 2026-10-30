import { callUpstream } from "@/lib/bff-upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

// Send an undelivered alert again. ADMIN only (edge MUTATION_POLICY, and the Go API additionally requires MFA).
// Strict body allow-list: { reason, confirmDuplicateRisk }. The reason's length and the duplicate-risk
// confirmation are decided by the Go API too; this route only refuses a body that is not even the right shape.

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const ID = /^[0-9a-fA-F-]{16,64}$/;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  const raw = await req.text();
  let body = "{}";
  let bad: Response | null = null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isObj(parsed)) throw new Error("not an object");
    const clean: Record<string, unknown> = {};
    if (typeof parsed.reason === "string") clean.reason = parsed.reason;
    clean.confirmDuplicateRisk = parsed.confirmDuplicateRisk === true;
    body = JSON.stringify(clean);
  } catch {
    bad = Response.json({ error: "invalid_body" }, { status: 400 });
  }
  return callUpstream({
    path: `/api/alert-deliveries/${encodeURIComponent(id)}/redrive`,
    method: "POST",
    contentType: "application/json",
    body,
    precheck: () =>
      !ID.test(id)
        ? Response.json({ error: "invalid_id" }, { status: 400 })
        : (bad ?? (raw.length > 4096 ? Response.json({ error: "payload_too_large" }, { status: 413 }) : null)),
    validate: (b) => (isObj(b) && b.queued === true && b.status === "pending" ? null : "redrive not confirmed"),
  });
}
