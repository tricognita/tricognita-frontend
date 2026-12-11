/**
 * lib/public-api-url.ts: the host a customer's own systems call with an API key.
 *
 * Deliberately not SENTINEL_API_URL. That is where this server reaches the Go API, which may be an internal or
 * origin address that refuses traffic not sent through the edge; printing it would hand customers a host that does
 * not work, or one that should not be published. PUBLIC_API_BASE_URL is set only to the published API host. When it
 * is unset or not a plain origin, the page says so instead of guessing one.
 */

export function publicApiBaseUrl(env: Record<string, string | undefined> = process.env): string | null {
  const raw = env.PUBLIC_API_BASE_URL?.trim();
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const isProd = env.NODE_ENV === "production" || env.VERCEL_ENV === "production";
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local && !isProd)) return null;
  // An origin only: credentials, a path, a query or a fragment would be printed into customers' integrations.
  if (u.username || u.password || (u.pathname !== "/" && u.pathname !== "") || u.search || u.hash) return null;
  return u.origin;
}
