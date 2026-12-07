import { sessionCookieName, refreshCookieName, REFRESH_COOKIE_PATH, LEGACY_REFRESH_COOKIE_PATH } from "@/lib/auth";

/** Set-Cookie values that expire both auth cookies (the refresh cookie at its current and its earlier path). */
export function clearedAuthCookieValues(): string[] {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return [
    `${sessionCookieName()}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secure}`,
    ...[REFRESH_COOKIE_PATH, LEGACY_REFRESH_COOKIE_PATH].map((path) => `${refreshCookieName()}=; HttpOnly; Path=${path}; SameSite=Strict; Max-Age=0${secure}`),
  ];
}

/**
 * Expires only the refresh cookie scoped to the pre-/api/auth path. Sign-in and rotation emit it so a browser that
 * still holds an old-build cookie cannot send it ahead of the new one (the longer path is sent first and would be
 * the one the route reads).
 */
export function legacyRefreshCookieClear(): string {
  return `${refreshCookieName()}=; HttpOnly; Path=${LEGACY_REFRESH_COOKIE_PATH}; SameSite=Strict; Max-Age=0; Secure`;
}

/** Headers that expire the auth cookies — one Set-Cookie per cookie (a comma-joined value is parsed as one). */
export function clearedAuthCookieHeaders(extra: Record<string, string> = {}): Headers {
  const headers = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store", ...extra });
  for (const v of clearedAuthCookieValues()) headers.append("Set-Cookie", v);
  return headers;
}
