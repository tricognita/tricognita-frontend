/**
 * The platform operator's own tenant slug (F-9).
 *
 * The Go API owns this value (PLATFORM_TENANT_SLUG, default "tricognita-global",
 * api/platform_tenants.go). The BFF reads the SAME variable with the SAME default
 * and the SAME shape rule, so the two cannot silently diverge: a platform
 * admin's session tenant must equal the slug Go resolves, or every platform
 * surface is refused. Server-side only; never import this from a client component.
 *
 * Shape mirrors Go's tenantSlugRe: lowercase, starts with a letter, 3-63 chars.
 * A malformed override throws at load (fail closed) instead of being used.
 */
export const DEFAULT_PLATFORM_TENANT = "tricognita-global";

const PLATFORM_SLUG_RE = /^[a-z][a-z0-9-]{1,61}[a-z0-9]$/;

export function resolvePlatformTenant(env: Record<string, string | undefined> = process.env): string {
  const v = (env.PLATFORM_TENANT_SLUG ?? "").trim();
  if (v === "") return DEFAULT_PLATFORM_TENANT;
  if (!PLATFORM_SLUG_RE.test(v)) {
    throw new Error("PLATFORM_TENANT_SLUG must be a lowercase slug of 3-63 characters starting with a letter");
  }
  return v;
}

export const PLATFORM_TENANT = resolvePlatformTenant();
