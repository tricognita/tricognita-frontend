import { sessionCookieName, refreshCookieName } from "@/lib/auth";

/** Headers that expire both auth cookies — one Set-Cookie per cookie (a comma-joined value is parsed as one). */
export function clearedAuthCookieHeaders(extra: Record<string, string> = {}): Headers {
  const headers = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store", ...extra });
  headers.append("Set-Cookie", `${sessionCookieName()}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0; Secure`);
  headers.append("Set-Cookie", `${refreshCookieName()}=; HttpOnly; Path=/api/auth/refresh; SameSite=Strict; Max-Age=0; Secure`);
  return headers;
}
