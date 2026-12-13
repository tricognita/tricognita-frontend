/**
 * lib/upstream-path.ts: build Go API paths from request values safely.
 *
 * Next.js decodes dynamic route params, so a request for
 * /api/controls/%2e%2e/history hands the handler the string "..", and
 * /api/guard/%2e%2e/dspm/assets hands the guard proxy ["..", "dspm", "assets"].
 * Interpolated into `${GO_API}/api/controls/${id}/history`, the URL parser
 * resolves the dot segments and the BFF calls a different Go endpoint than the
 * one the edge middleware authorised, carrying the caller's own JIT token.
 * encodeURIComponent alone does not help: it leaves "." and ".." unchanged.
 *
 * upstreamSegment() returns a value that is always exactly one path segment:
 * it refuses empty values, the dot segments, any path separator ("/" or "\"),
 * control characters, over-long values and lone surrogates (on which
 * encodeURIComponent would throw a URIError and surface as a 500), and
 * percent-encodes the rest. isSafeUpstreamPath() is the same rule applied to a
 * whole already-built path, used as a net inside the shared proxy helpers.
 *
 * null / false means "cannot be used": the caller answers 400 (invalid_path_parameter)
 * after authentication and never calls the upstream API.
 */

/** Longest single path segment accepted. Ids the product uses are far shorter (UUIDs, control ids, action names). */
export const MAX_UPSTREAM_SEGMENT = 256;

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function decodeOnce(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

export function upstreamSegment(raw: string | undefined | null): string | null {
  if (typeof raw !== "string" || raw === "" || raw === "." || raw === "..") return null;
  if (raw.length > MAX_UPSTREAM_SEGMENT) return null;
  if (raw.includes("/") || raw.includes("\\") || CONTROL_CHARS.test(raw)) return null;
  try {
    return encodeURIComponent(raw);
  } catch {
    return null; // lone surrogate: not a valid string to send anywhere
  }
}

/** Every segment of a catch-all param, or null if any segment is unusable. */
export function upstreamSegments(raw: string[] | undefined): string[] | null {
  if (!raw) return [];
  const out: string[] = [];
  for (const s of raw) {
    const seg = upstreamSegment(s);
    if (seg === null) return null;
    out.push(seg);
  }
  return out;
}

/**
 * True when a built upstream path ("/api/...", optional "?query") stays inside one
 * resolved location: no segment is, or decodes to, "." or "..", none decodes to
 * something containing a separator, backslash or control character, and the path
 * does not smuggle a scheme or host ("//host/...").
 */
export function isSafeUpstreamPath(path: string): boolean {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) return false;
  const pathname = path.split("?", 1)[0].split("#", 1)[0];
  if (pathname.includes("\\") || CONTROL_CHARS.test(pathname)) return false;
  for (const segment of pathname.split("/").slice(1)) {
    const decoded = decodeOnce(segment);
    if (decoded === null) return false;
    if (decoded === "." || decoded === "..") return false;
    // A segment that only *decodes* to a separator ("..%2F..") can be re-split by the upstream router.
    if (decoded.includes("/") || decoded.includes("\\") || CONTROL_CHARS.test(decoded)) return false;
  }
  return true;
}

/** The 400 every proxy answers when a path parameter is unusable. */
export function invalidPathParam(): Response {
  return Response.json(
    { error: "invalid_path_parameter", message: "A path parameter is empty, contains a path separator or dot segment, or is too long." },
    { status: 400 },
  );
}
