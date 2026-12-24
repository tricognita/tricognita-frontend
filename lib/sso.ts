/** Server-side helpers for the single sign-on routes: the two short-lived cookies and the per-address limit. */
import { createHash, randomBytes } from "node:crypto";
import { checkLimit, recordFailure } from "@/lib/rate-limit";
import { resolveClientIp, UNATTRIBUTED } from "@/lib/client-ip";

/** Ties an attempt to the browser that started it. Lax: the identity provider returns by a top-level GET. */
export const BINDING_COOKIE = "sso_binding";
/** Second-factor step: "<continuation>.<binding>", only ever read by our own page's POST. */
export const MFA_COOKIE = "sso_mfa";

/** Single sign-on needs the Go-owned identity store. */
export const ssoEnabled = () => process.env.IDENTITY_SOURCE === "postgres";

export const newBinding = () => randomBytes(32).toString("base64url");
export const bindingHash = (v: string) => createHash("sha256").update(v).digest("base64url");

/** maxAge 0 clears the cookie. */
export function ssoCookie(name: typeof BINDING_COOKIE | typeof MFA_COOKIE, value: string, maxAge: number): string {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${name}=${value}; HttpOnly; Path=/api/auth/sso; SameSite=${name === MFA_COOKIE ? "Strict" : "Lax"}; Max-Age=${maxAge}${secure}`;
}

export function readCookie(req: Request, name: string): string {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return "";
}

// Every call counts, successful or not. Higher than the password cap: an office behind one address signs in together.
const MAX_PER_MINUTE = 30;
const UNATTRIBUTED_MAX_PER_MINUTE = 300;

/** Seconds to wait when this address is over the limit, otherwise null. */
export async function ssoLimited(req: Request, step: "start" | "callback" | "mfa"): Promise<number | null> {
  const ip = resolveClientIp(req.headers).ip;
  const max = ip === UNATTRIBUTED ? UNATTRIBUTED_MAX_PER_MINUTE : MAX_PER_MINUTE;
  const key = `sso-${step}:ip:${ip}`;
  const check = await checkLimit(key, Date.now(), max);
  if (!check.allowed) return check.retryAfterSeconds;
  await recordFailure(key, Date.now(), max);
  return null;
}
