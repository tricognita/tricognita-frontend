/**
 * lib/session-sat.ts: the session authentication time (`sat`) rule shared by the session cookie, the refresh
 * token and the JIT minter. Dependency-free so Edge middleware, Node routes and unit tests can all import it.
 *
 * A usable `sat` is integer unix SECONDS, positive, and not after the token's own issue time (+60 s skew), the
 * same bounds the Go API enforces (`0 <= sat <= iat + 60`, docs/02_Company/Backend/AUTH_CONTRACT_BFF_GO.md §2).
 * A milliseconds value fails here instead of producing a session Go can never void.
 */
export function validSat(sat: unknown, iat: unknown): sat is number {
  const ref = typeof iat === "number" && Number.isFinite(iat) ? iat : Math.floor(Date.now() / 1000);
  return typeof sat === "number" && Number.isInteger(sat) && sat > 0 && sat <= ref + 60;
}
