/**
 * lib/origin-auth: proves to the Go API that a request came from this BFF (Vercel) and not from someone calling the
 * Fly hostname directly.
 *
 * The Go API already enforces `X-Cloudflare-Secret` when CLOUDFLARE_SHARED_SECRET is set on Fly
 * (api/main.go cloudflareOnlyMiddleware; /healthz, /readyz and / are exempt). That check was never usable without a
 * Cloudflare Transform Rule, and no BFF code sent the header, so setting the secret broke every dashboard call
 * (production P0, 2026-10-11). This module is the matching BFF half.
 *
 * Rules:
 *   - The secret is read from API_ORIGIN_SECRET (server-only; never NEXT_PUBLIC_*). It must equal Fly's
 *     CLOUDFLARE_SHARED_SECRET. Unset or shorter than 32 characters means "do not send a header", which keeps today's
 *     behaviour (Fly does not enforce while its own secret is unset).
 *   - The header is added ONLY to requests whose origin equals the configured Go API origin. It is never sent to any
 *     other host, and never reaches the browser.
 *   - Dependency-free: it runs in the Edge middleware runtime as well as Node.
 */

export const ORIGIN_HEADER = "X-Cloudflare-Secret";
const MIN_LEN = 32;

type Env = Record<string, string | undefined>;

export function originSecret(env: Env = process.env): string | null {
  const s = (env.API_ORIGIN_SECRET ?? "").trim();
  return s.length >= MIN_LEN ? s : null;
}

function originOf(u: string): string | null {
  try {
    return new URL(u).origin;
  } catch {
    return null;
  }
}

/** Returns init with the origin header merged in when (and only when) `url` targets `goApi`. Never mutates `init`. */
export function withOriginAuth(url: string, init: RequestInit | undefined, goApi: string, env: Env = process.env): RequestInit | undefined {
  const secret = originSecret(env);
  if (!secret) return init;
  const target = originOf(url);
  const api = originOf(goApi);
  if (!target || !api || target !== api) return init;
  const headers = new Headers(init?.headers);
  headers.set(ORIGIN_HEADER, secret);
  return { ...init, headers };
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
const INSTALLED = Symbol.for("tricognita.originAuthFetch");

/**
 * Wraps `target.fetch` once so every BFF -> Go API call carries the origin header, however the route issued it
 * (bff-upstream, goFetch, or a raw fetch). Idempotent. Calls with a Request object are handled by URL only.
 */
export function installOriginAuthFetch(target: { fetch: FetchLike }, goApi: string, env: Env = process.env): boolean {
  const t = target as unknown as Record<symbol, unknown>;
  if (t[INSTALLED]) return false;
  if (!originSecret(env)) return false; // nothing to send: leave fetch untouched
  const original = target.fetch.bind(target);
  target.fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as Request).url;
    if (typeof input === "object" && !(input instanceof URL) && !init) {
      // A Request object with no init: merge via a cloned Request so existing headers and body survive.
      const merged = withOriginAuth(url, { headers: (input as Request).headers }, goApi, env);
      if (merged && merged.headers) return original(new Request(input as Request, { headers: merged.headers }));
    }
    return original(input, withOriginAuth(url, init, goApi, env));
  };
  t[INSTALLED] = true;
  return true;
}
