/**
 * lib/legacy-gate.ts — the single allow-list for the pre-Phase-1 ("legacy")
 * dashboard routes in app/dashboard/(legacy).
 *
 * Many legacy pages render synthetic demo data. In the beta nobody may reach
 * them by direct URL, refreshed session or old bookmark, so the decision is made
 * once, here, and enforced once, in middleware.ts after sign-in and RBAC. It is
 * NOT a per-page patch: a legacy URL is served only if it is listed in
 * LEGACY_ALLOWED. Everything else under /dashboard that is not a product route
 * is redirected to its product equivalent or answered with the explicit
 * "not available in this beta" page.
 *
 * lib/legacy-gate.test.ts walks app/dashboard/(legacy) and fails if a legacy
 * page exists that this file does not classify, so a new legacy route cannot
 * ship ungated.
 *
 * Dependency-free so it can be unit-tested without the Next.js runtime.
 */

/**
 * Legacy pages that stay live in the beta: the platform operator's own consoles.
 * They read /api/admin/* (live data, no synthetic fallback), and middleware
 * additionally restricts them to the platform tenant (isPlatformOnlyPage).
 */
export const LEGACY_ALLOWED: readonly string[] = [
  "/dashboard/admin/commercial",
  "/dashboard/admin/feedback",
  "/dashboard/admin/insights",
  "/dashboard/admin/leads",
  "/dashboard/admin/operations",
  "/dashboard/admin/pilot-health",
  "/dashboard/admin/platform",
  "/dashboard/admin/trace",
];

/** Legacy URLs that have a live product page: redirected there. */
export const LEGACY_REDIRECTS: Readonly<Record<string, string>> = {
  "/dashboard/executive": "/dashboard/overview",
  "/dashboard/compliance": "/dashboard/controls",
  "/dashboard/control-posture": "/dashboard/controls",
  "/dashboard/findings-legacy": "/dashboard/findings",
  "/dashboard/assurance-legacy": "/dashboard/assurance",
  "/dashboard/audit": "/dashboard/audit-trail",
  "/dashboard/audit-trail-legacy": "/dashboard/audit-trail",
  "/dashboard/credentials": "/dashboard/cloud-accounts",
  "/dashboard/exports": "/dashboard/reports",
  // No page of its own: a guessed or bookmarked URL for the evidence screen.
  "/dashboard/evidence": "/dashboard/reports/evidence",
  "/dashboard/iac": "/dashboard/code-security",
  "/dashboard/users": "/dashboard/admin/users",
  "/dashboard/settings": "/dashboard/admin/settings",
  "/dashboard/alert-routes": "/dashboard/admin/alert-routes",
  "/dashboard/api-keys": "/dashboard/admin/api-keys",
  "/dashboard/dspm": "/dashboard/data-security",
  "/dashboard/k8s": "/dashboard/kubernetes",
  "/dashboard/plan": "/dashboard/account/plan",
  "/dashboard/attack-graph": "/dashboard/attack-paths",
};

/**
 * Legacy URLs with no product equivalent: answered with the unavailable page.
 * Informational list (used by the matrix and the tests); the gate itself treats
 * ANY legacy path that is neither allowed nor redirected as unavailable.
 */
export const LEGACY_UNAVAILABLE: readonly string[] = [
  "/dashboard/ai-security",
  "/dashboard/aria",
  "/dashboard/datasets",
  "/dashboard/finops-security",
  "/dashboard/guard",
  "/dashboard/guard/policies",
  "/dashboard/guard/reports",
  "/dashboard/incidents",
  "/dashboard/queue",
  "/dashboard/services",
  "/dashboard/soc",
  "/dashboard/threat-intel",
  "/dashboard/zero-trust",
];

/** Pages that exist in the product shell; never gated. Prefix match on segment boundaries. */
export const PRODUCT_PREFIXES: readonly string[] = [
  "/dashboard/overview",
  "/dashboard/controls",
  "/dashboard/findings",
  "/dashboard/problems",
  "/dashboard/scans",
  "/dashboard/code-security",
  "/dashboard/remediation",
  "/dashboard/assurance",
  "/dashboard/reports",
  "/dashboard/audit-trail",
  "/dashboard/assets",
  "/dashboard/ai-assets",
  "/dashboard/ownership",
  "/dashboard/vulnerabilities",
  "/dashboard/containers",
  "/dashboard/identity-risk",
  "/dashboard/data-security",
  "/dashboard/kubernetes",
  "/dashboard/threats",
  "/dashboard/coverage",
  "/dashboard/check-coverage",
  "/dashboard/attack-paths",
  "/dashboard/security-graph",
  "/dashboard/cloud-accounts",
  "/dashboard/operations",
  "/dashboard/account",
  "/dashboard/admin/users",
  "/dashboard/admin/access-reviews",
  "/dashboard/admin/custom-roles",
  "/dashboard/admin/custom-frameworks",
  "/dashboard/admin/settings",
  "/dashboard/admin/alert-routes",
  "/dashboard/alert-deliveries",
  "/dashboard/admin/api-keys",
  "/dashboard/beta-unavailable",
];

export const UNAVAILABLE_PATH = "/dashboard/beta-unavailable";

export type LegacyDecision =
  | { kind: "allow" }
  | { kind: "redirect"; to: string }
  | { kind: "unavailable" };

const under = (p: string, prefix: string) => p === prefix || p.startsWith(prefix + "/");

function normalize(pathname: string): string {
  const p = pathname.replace(/\/+$/, "");
  return p === "" ? "/" : p;
}

/**
 * Decide what to do with a /dashboard path. Non-dashboard paths, "/dashboard"
 * itself (middleware sends it to Overview) and product pages are allowed.
 * `demoEnabled` is the non-production opt-in (never honoured in production
 * by the caller).
 */
export function legacyDecision(pathname: string, demoEnabled = false): LegacyDecision {
  const p = normalize(pathname);
  if (p === "/dashboard" || !p.startsWith("/dashboard/")) return { kind: "allow" };
  if (demoEnabled) return { kind: "allow" };
  if (PRODUCT_PREFIXES.some((x) => under(p, x))) return { kind: "allow" };
  if (LEGACY_ALLOWED.some((x) => under(p, x))) return { kind: "allow" };
  for (const [from, to] of Object.entries(LEGACY_REDIRECTS)) {
    if (under(p, from)) return { kind: "redirect", to };
  }
  return { kind: "unavailable" };
}

/** Demo opt-in: dev/test only, never in a production build. */
export function legacyDemoEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.NODE_ENV !== "production" && env.NEXT_PUBLIC_ENABLE_LEGACY_DASHBOARD === "true";
}
