import { completeSetupPassword, isIdentityUnavailable } from "@/lib/users-go";
import { checkLimit, recordFailure } from "@/lib/rate-limit";
import { resolveClientIp, UNATTRIBUTED } from "@/lib/client-ip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 2 * 1024;
const PW_MIN = 12;
const PW_MAX = 256;
// Callers with no trusted address share one bucket; give it the same high cap the login route uses.
const UNATTRIBUTED_IP_MAX_FAILURES = 300;

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra } });

/**
 * POST /api/auth/setup-password  { token, password }   PUBLIC (see PUBLIC_API); Origin allow-list still applies.
 *
 * Redeems the one-time link emailed by /api/admin/platform/setup-link. Go checks the token (hash lookup, unused,
 * unexpired), the password policy, sets the password and activates the account in one transaction. A bad, used or
 * expired token is always the same `invalid_or_expired_link`. The user then signs in normally; administrators are
 * forced through MFA enrolment on that first sign-in as for any other login.
 */
export async function POST(req: Request): Promise<Response> {
  let body: { token?: unknown; password?: unknown };
  try {
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) return json({ error: "payload_too_large" }, 413);
    body = JSON.parse(text);
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  const token = typeof body.token === "string" ? body.token.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!token || token.length > 128) return json({ error: "invalid_or_expired_link" }, 400);
  if (password.length < PW_MIN || password.length > PW_MAX) {
    return json({ error: "weak_password", message: `Password must be ${PW_MIN} to ${PW_MAX} characters.` }, 400);
  }

  const ip = resolveClientIp(req.headers).ip;
  const ipMax = ip !== UNATTRIBUTED ? undefined : UNATTRIBUTED_IP_MAX_FAILURES;
  const ipKey = `setup:${ip}`;
  const check = await checkLimit(ipKey, Date.now(), ipMax);
  if (!check.allowed) return json({ error: "rate_limited", retryAfterSeconds: check.retryAfterSeconds }, 429, { "Retry-After": String(check.retryAfterSeconds) });

  try {
    const r = await completeSetupPassword(token, password);
    if (r === "ok") return json({ ok: true });
    if (r === "weak_password") return json({ error: "weak_password", message: `Password must be ${PW_MIN} to ${PW_MAX} characters.` }, 400);
    await recordFailure(ipKey, Date.now(), ipMax);
    return json({ error: "invalid_or_expired_link", message: "This link is invalid or has expired. Ask your administrator for a new one." }, 400);
  } catch (err) {
    if (isIdentityUnavailable(err)) return json({ error: "identity_unavailable" }, 503, { "Retry-After": "5" });
    throw err;
  }
}
