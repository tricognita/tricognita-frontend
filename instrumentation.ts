import { resolveGoApi } from "@/lib/go-api-url";
import { installOriginAuthFetch } from "@/lib/origin-auth";

/**
 * Runs once per server instance, in both the Node.js and Edge runtimes. It makes every BFF -> Go API request carry
 * the origin header (lib/origin-auth.ts) so Fly can refuse direct calls to its hostname.
 * A no-op until API_ORIGIN_SECRET is configured.
 */
export function register(): void {
  installOriginAuthFetch(globalThis as unknown as { fetch: typeof fetch }, resolveGoApi());
}
