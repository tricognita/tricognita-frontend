/**
 * lib/modules.ts: the canonical module list and the server-side module decision (RC-3 P0-3).
 *
 * Edge-safe and pure. The list and the route map are an exact copy of api/modules.go (canonicalModules, moduleRoutes,
 * defaultModulesFor, moduleAllowed); each repository pins its copy with a parity test against the same literal, so a
 * change in one without the other fails CI. The Go API makes the same decision from the database on every module-gated
 * route; this copy lets the BFF refuse a call before it is forwarded, and validates what administrators write.
 * Hiding a menu entry is never authorization.
 */

export const CANONICAL_MODULES = [
  "Overview", "ARIA Console", "ARIA Guard", "Attack Graph", "Incidents", "Zero Trust", "AI Security", "FinOps",
  "Threat Intel", "Compliance", "Services", "Audit Trail", "Settings", "Users", "Assurance", "Findings",
] as const;

export type ModuleId = (typeof CANONICAL_MODULES)[number];

/** Not part of the default set of a non-ADMIN user. */
export const ADMIN_ONLY_MODULES: readonly string[] = ["Settings", "Users"];

export function isCanonicalModule(m: unknown): m is ModuleId {
  return typeof m === "string" && (CANONICAL_MODULES as readonly string[]).includes(m);
}

/** Returns an error message, or null when every identifier is canonical and none is repeated. */
export function validateModules(mods: unknown): string | null {
  if (!Array.isArray(mods)) return "modules must be an array";
  const seen = new Set<string>();
  for (const m of mods) {
    if (!isCanonicalModule(m)) return `unknown module ${JSON.stringify(m)}`;
    if (seen.has(m)) return `duplicate module ${JSON.stringify(m)}`;
    seen.add(m);
  }
  return null;
}

/** The explicit list a new user receives when none is given. Stored, so a later change never widens an account. */
export function defaultModulesFor(role: string): string[] {
  return CANONICAL_MODULES.filter((m) => role === "ADMIN" || !ADMIN_ONLY_MODULES.includes(m));
}

/** API path prefix -> module. Longest prefix wins; a path matching none is not module-gated. */
export const MODULE_ROUTES: ReadonlyArray<readonly [string, ModuleId]> = [
  ["/api/aria", "ARIA Console"],
  ["/api/guard", "ARIA Guard"],
  ["/api/age", "Attack Graph"],
  ["/api/compliance", "Compliance"],
  ["/api/controls", "Compliance"],
  ["/api/assurance", "Assurance"],
  ["/api/verification-runs", "Assurance"],
  ["/api/evidence", "Assurance"],
  ["/api/findings", "Findings"],
  ["/api/cloud/ciem", "Findings"],
  ["/api/aws/security-graph", "Findings"],
  ["/api/aws/attack-paths", "Findings"],
  ["/api/aws/identities", "Findings"],
  ["/api/cloud/attack-paths", "Attack Graph"],
  ["/api/cloud/graph", "Attack Graph"],
  ["/api/cloud/cwpp", "Findings"],
  ["/api/cloud/kspm", "Findings"],
  ["/api/cloud/dspm", "Findings"],
  ["/api/cloud/vulnerabilities", "Findings"],
  ["/api/cloud/package-vulnerabilities", "Findings"],
  ["/api/cloud/containers", "Findings"],
  ["/api/cloud/threats", "Findings"],
  ["/api/threats", "Findings"],
  ["/api/cloud/cdr", "Findings"],
  ["/api/cloud/cnapp", "Findings"],
  ["/api/cloud/problems", "Findings"],
  ["/api/remediation", "Findings"],
  ["/api/remediate", "Findings"],
  ["/api/approvals", "Findings"],
  ["/api/drift", "Services"],
  ["/api/configdiff", "Services"],
  ["/api/iac", "Services"],
  ["/api/iacpatch", "Findings"],
  ["/api/code", "Findings"],
  ["/api/codescan", "Findings"],
  ["/api/codetocloud", "Findings"],
  ["/api/supplychain", "Findings"],
  ["/api/investigation", "Attack Graph"],
  ["/api/k8s", "Services"],
  ["/api/dspm", "Services"],
  ["/api/threatintel", "Threat Intel"],
  ["/api/audit-trail", "Audit Trail"],
  ["/api/audit", "Audit Trail"],
  ["/admin/audit", "Audit Trail"],
  // Settings-class APIs (credentials, cloud accounts, assessments, API keys, alert routes and deliveries) are NOT module-gated:
  // the reviewed role matrix (lib/api-authz.ts) governs them, as RC-1 verified in a browser. See api/modules.go.
  ["/api/reports", "Overview"],
];

/** The module governing `pathname`, or null when the path is not module-gated. Prefixes match on a path-segment boundary. */
export function routeModule(pathname: string): ModuleId | null {
  // Writing one's own audit record (sign-in, password change) is not reading the log. Same exemption in api/modules.go.
  if (pathname === "/api/audit/client-event") return null;
  let best = 0;
  let mod: ModuleId | null = null;
  for (const [prefix, m] of MODULE_ROUTES) {
    if ((pathname === prefix || pathname.startsWith(prefix + "/")) && prefix.length > best) {
      best = prefix.length;
      mod = m;
    }
  }
  return mod;
}

/**
 * The single decision. ADMIN is never restricted by a module list. For every other role a missing list (null/undefined)
 * grants nothing: absence of a grant is not a grant.
 */
export function moduleAllowed(role: string, modules: readonly string[] | null | undefined, module: string | null): boolean {
  if (module === null || role === "ADMIN") return true;
  if (!modules) return false;
  return modules.includes(module);
}
