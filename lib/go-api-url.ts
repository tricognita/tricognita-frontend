/**
 * lib/go-api-url.ts: the Go API base URL. Dependency-free on purpose: the Edge middleware imports it
 * (through lib/session-live.ts), and lib/jit-secret.ts pulls in node:crypto, which the Edge bundle cannot use.
 */

export function resolveGoApi(): string {
  const isProd = process.env.NODE_ENV === "production" || process.env.VERCEL_ENV === "production";
  // Canonical env var: SENTINEL_API_URL.
  // NEXT_PUBLIC_API_URL and ARIA_BACKEND_URL are deprecated — migrate to SENTINEL_API_URL.
  const legacy = process.env.NEXT_PUBLIC_API_URL ?? process.env.ARIA_BACKEND_URL;
  if (legacy && !process.env.SENTINEL_API_URL) {
    console.warn(
      "[jit-secret] NEXT_PUBLIC_API_URL / ARIA_BACKEND_URL are deprecated. " +
        "Set SENTINEL_API_URL instead.",
    );
  }
  const raw = (
    process.env.SENTINEL_API_URL ??
    legacy ??
    (isProd ? "https://api.must-be-configured.invalid" : "http://localhost:8787")
  ).trim();
  if (!raw) return isProd ? "https://api.must-be-configured.invalid" : "http://localhost:8787";
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  return withScheme.replace(/\/+$/, "");
}
