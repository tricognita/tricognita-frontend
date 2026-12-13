/** Edge-safe request id: the caller's X-Request-ID when short and safe, otherwise a fresh one (log-injection safe). */
export const REQUEST_ID_HEADER = "x-request-id";

export function requestIdFromHeaders(headers: Headers): string {
  const incoming = headers.get(REQUEST_ID_HEADER);
  if (incoming && /^[a-zA-Z0-9-]{4,64}$/.test(incoming)) return incoming;
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
    : Math.random().toString(16).slice(2, 14);
}
