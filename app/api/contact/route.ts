import { NextRequest } from "next/server";
import { submitLead } from "@/lib/leads";
import { notifyContactForm } from "@/lib/notify";
import { checkLimit, recordFailure, clientIpFromHeaders } from "@/lib/rate-limit";
import { validateContact, honeypotTripped, leadRateKey } from "@/lib/lead-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/contact — public "Contact sales" form.
 *
 * The lead is PERSISTED first (shared inbox with /api/leads, read by the founder in the admin inbox).
 * Success is reported only when the lead is stored or is a recent duplicate; if storage is unavailable we
 * answer 503 so the visitor is told to email us — never a silent drop. The notification email is a
 * best-effort extra, never the system of record.
 */
export async function POST(req: NextRequest): Promise<Response> {
  const body = await req.json().catch(() => null);

  // Bots that fill the hidden field get a generic success and nothing is stored or emailed.
  if (honeypotTripped(body)) return Response.json({ success: true }, { status: 200 });

  const key = leadRateKey("contact", clientIpFromHeaders(req));
  const limit = await checkLimit(key);
  if (!limit.allowed) {
    return Response.json(
      { error: "rate_limited", message: "Too many requests. Please try again shortly." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }

  const v = validateContact(body);
  if (!v.ok) return Response.json({ error: v.error }, { status: 400 });
  await recordFailure(key); // counts every accepted-for-processing attempt toward the per-IP window

  const { name, email, company, message } = v.value;
  const result = await submitLead({
    kind: "contact",
    name,
    email,
    company,
    use_case: message,
    source_path: req.headers.get("referer") ?? undefined,
    user_agent: req.headers.get("user-agent") ?? undefined,
  });

  if (result.status === "redis_unavailable") {
    return Response.json(
      {
        error: "lead_store_unavailable",
        message: "We couldn't save your details right now. Please email founders@tricognita.com directly.",
      },
      { status: 503 },
    );
  }

  if (result.status === "stored") {
    notifyContactForm(name, email, company, message).catch((err) => console.error("[contact] notify failed:", err));
  }
  return Response.json({ success: true, status: result.status }, { status: 200 });
}
