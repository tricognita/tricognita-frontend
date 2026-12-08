/**
 * lib/safe-next.ts — the post-login redirect target (`?next=`), restricted to this origin.
 *
 * A prefix check alone is not enough: browsers strip ASCII tab/CR/LF anywhere in a URL and treat "\" as "/", so
 * "/\t/evil.com" (sent as ?next=/%09/evil.com) passed a `startsWith("//")` test and then resolved to
 * https://evil.com. Here the value is rejected if it contains any control character or backslash, must start with
 * a single "/", and must still resolve to the same origin when parsed; only its path, query and fragment are
 * returned, never a scheme or host.
 */
export function safeNext(raw: string | null | undefined, fallback = "/dashboard"): string {
  if (!raw) return fallback;
  if (/[\u0000-\u001f\u007f\\]/.test(raw)) return fallback;
  if (!raw.startsWith("/") || raw.startsWith("//")) return fallback;
  const base = "https://same-origin.invalid";
  let u: URL;
  try {
    u = new URL(raw, base);
  } catch {
    return fallback;
  }
  if (u.origin !== base) return fallback;
  return u.pathname + u.search + u.hash;
}
