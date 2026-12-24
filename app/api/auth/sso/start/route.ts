/**
 * POST /api/auth/sso/start {organisation}: an organisation name or a work email (only its domain is sent on).
 * Sets the browser binding cookie and returns the identity provider address to navigate to.
 */
import { ssoPost } from "@/lib/identity-client";
import { isPlausibleEmail } from "@/lib/email-format";
import { BINDING_COOKIE, MFA_COOKIE, bindingHash, newBinding, ssoCookie, ssoEnabled, ssoLimited } from "@/lib/sso";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 2 * 1024;

export async function POST(req: Request): Promise<Response> {
  const rid = req.headers.get("x-request-id") ?? crypto.randomUUID();
  const headers = () => new Headers({ "Cache-Control": "no-store", "X-Request-ID": rid });
  const refuse = (status: number, error: string) => Response.json({ error }, { status, headers: headers() });

  const retryAfter = await ssoLimited(req, "start");
  if (retryAfter !== null) {
    const h = headers();
    h.set("Retry-After", String(retryAfter));
    return Response.json({ error: "rate_limited" }, { status: 429, headers: h });
  }

  let organisation: unknown;
  try {
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) return refuse(413, "payload_too_large");
    organisation = (JSON.parse(text) as { organisation?: unknown }).organisation;
  } catch {
    return refuse(400, "invalid_json");
  }
  const typed = typeof organisation === "string" ? organisation.trim().toLowerCase() : "";
  const tenant = typed.includes("@") ? (isPlausibleEmail(typed) ? typed.slice(typed.lastIndexOf("@") + 1) : "") : typed;
  if (!tenant || tenant.length > 253) return refuse(400, "invalid_organisation");
  if (!ssoEnabled()) return refuse(404, "sso_not_found");

  try {
    const binding = newBinding();
    const { status, data } = await ssoPost("start", { tenant, binding: bindingHash(binding) });
    if (status === 404) return refuse(404, "sso_not_found");
    if (status === 429) return refuse(429, "too_many_attempts");
    const url = status === 200 && typeof data.authorize_url === "string" ? data.authorize_url : "";
    if (!URL.canParse(url) || new URL(url).protocol !== "https:") {
      console.error(`[auth/sso/start] rid=${rid} no usable answer (upstream ${status})`);
      return refuse(503, "sso_unavailable");
    }
    const h = headers();
    h.append("Set-Cookie", ssoCookie(BINDING_COOKIE, binding, 600));
    h.append("Set-Cookie", ssoCookie(MFA_COOKIE, "", 0));
    return Response.json({ authorize_url: url }, { headers: h });
  } catch {
    console.error(`[auth/sso/start] rid=${rid} identity service unavailable`);
    return refuse(503, "sso_unavailable");
  }
}
