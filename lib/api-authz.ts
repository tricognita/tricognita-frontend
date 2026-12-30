/**
 * lib/api-authz.ts — canonical authorization policy for every /api route.
 *
 * This module is intentionally dependency-free (only a compile-time
 * `import type`) so it can be unit-tested without the Next.js runtime
 * (see frontend/test-authz-boundary.ts). It is imported by middleware.ts,
 * which remains the single enforcement point.
 *
 * GOVERNANCE: this file defines the edge authorization boundary. It is owned
 * by CODEOWNERS (`* @NITHISH282620`) and MUST be added to the
 * auth-boundary-guard blocking check's PROTECTED list
 * (.github/workflows/frontend-pr.yml) alongside middleware.ts.
 *
 * Batch 2.1 change: the classifier now FAILS CLOSED — a route that matches no
 * list returns "deny" (previously it returned "any", an implicit default-allow).
 * Every /api route must be classified into exactly one list below.
 */
import type { Role } from "./auth";

// Public API paths — no auth required.
export const PUBLIC_API = [
  "/api/auth/login",
  "/api/auth/register",
  "/api/auth/logout",
  // First-admin activation: the one-time emailed token is the credential. The Origin allow-list still runs first
  // (CSRF); the handler rate-limits by address and answers one generic error for any bad token.
  "/api/auth/setup-password",
  // Refresh runs when the 15-minute access cookie has EXPIRED (it is gone from the browser), so it cannot
  // require a session cookie at the edge. The route authenticates itself: signed refresh token, present in
  // the Redis store (rotation / replay detection), account re-read from Go. The cookie is path-scoped and
  // SameSite=Strict, and the Origin allow-list still runs first (CSRF).
  "/api/auth/refresh",
  // Single sign-on: these create the session, so there is none yet. The handlers rate-limit by address; callback and
  // mfa require the browser binding cookie set by start. The Origin allow-list still runs first for the POSTs.
  "/api/auth/sso/start",
  "/api/auth/sso/callback",
  "/api/auth/sso/mfa",
  "/api/marketing/contact",
  "/api/contact",
  "/api/healthz",
  "/api/leads",                 // marketing-site lead capture (rate-limited)
  // Company OS lead pull (contract lead-pull v1). No session of any kind: the handler verifies the HMAC in
  // X-CompanyOS-Auth (pull secret, 300 s window, constant-time) and answers 401 otherwise. Read-only GET.
  "/api/integrations/company-os/leads",
  // Deliveries from GitHub. No session of any kind: the credential is the signature of the body, which the Go API
  // verifies over the exact bytes before it reads them.
  "/api/integrations/github/webhook",
  // Read/scan API key automation surface (/api/v1/*). No browser session cookie at edge; the proxy and Go API
  // validate X-API-Key / Authorization: Bearer tck_... and enforce tenant/scope/rate limits fail-closed.
  "/api/v1",
];

// API paths requiring ADMIN.
// /api/scan (fleet scan) is platform-operator only: the Go API requires the CISO tier, which the BFF never mints, so
// no customer role can ever succeed. It is ADMIN-only here AND platform-tenant-only (PLATFORM_ONLY_API), so a customer
// ADMIN or SECOPS is refused at the edge instead of forwarding a request Go must refuse. Tenant-scoped scans use
// /api/cloud/scan and the assessment flow.
export const ADMIN_API = [
  "/api/scan",
  "/api/auth/users",
  "/api/api-keys/policy",
  "/api/access-reviews",            // who still has access: decisions remove users
  "/api/custom-roles",              // what a custom role allows and who holds it
  "/api/sso/config",                // the organisation's identity provider settings
  "/api/sso/links",                 // forgetting a user's identity provider link
  "/api/scim",                      // provisioning tokens and group to role mapping
  "/api/credentials/aws/organization", // member accounts, and connecting them
  "/api/aria/config/settings",
  "/api/aria/config/healing-mode",
  "/api/admin/feedback",  // cross-tenant feedback inbox (per-handler also checks)
  "/api/admin/insights",  // product telemetry rollup (per-handler also checks)
  "/api/admin/commercial",  // cross-tenant commercial view (per-handler also checks)
  "/api/admin/demo-reset",  // demo-mode only; per-handler returns 404 outside demo
  "/api/admin/leads",       // founder leads inbox (per-handler also checks)
  "/api/admin/pilot-health",// per-tenant pilot health rollup (per-handler also checks)
  // ── Batch 2.1: operator/admin endpoints that previously fell through to the
  // implicit default-allow. Safe to tighten — the dashboard already gates these
  // pages to ADMIN, so no non-admin role ever calls them.
  "/api/auth/admin-reset-password", // resets OTHER users' passwords → ADMIN only
  "/api/auth/admin-reset-mfa",      // removes ANOTHER user's authenticator → ADMIN only (handler re-checks; no self-reset)
  "/api/admin/ops",
  "/api/admin/platform",
  "/api/admin/webhooks",
  "/api/admin/webhook-drain",
  "/api/admin/health-aggregate",
  "/api/admin/deployment-verify",
  "/api/admin/exports",             // SIEM export (/admin/exports/siem.ndjson)
  // ── RBAC drift fix (LOOP2-A): these handlers enforce `session.role !== "ADMIN"`
  // → 403 on EVERY method, so their classification must be ADMIN (was AUTHENTICATED,
  // i.e. middleware looser than the handler). Verified per-method; narrow-only, no
  // behavioural change (non-admins were already 403'd by the handler).
  "/api/admin/incidents",           // handler is ADMIN-only on GET/POST/PATCH (the
                                    // old "SOC/Queue consumes it for non-admins"
                                    // comment was STALE — the handler 403s them; see
                                    // finding LOOP2-A-1)
  "/api/organizations",             // GET/POST both `!== ADMIN` → 403 (platform operator only)
  "/api/tenant/settings",           // GET/POST/PATCH `!== ADMIN` → 403 (tenant-scoped; not in PLATFORM_ONLY_API)
  "/api/datasets",                  // requireDatasetAccess() returns 401 for non-ADMIN
                                    // (covers /api/datasets/export via prefix)
];

// API paths whose handler enforces exactly { ADMIN, SECOPS } on every method.
// A precise bucket is required because ADMIN_API would drop SECOPS (regression) and
// SECOPS_API would admit 5 roles the handler rejects (drift). RBAC drift fix (LOOP2-A).
export const ADMIN_SECOPS_API = [
  "/api/marketing/leads",           // handler: `!== ADMIN && !== SECOPS` → 403
];

// API paths requiring ADMIN or SECOPS-tier.
export const SECOPS_API = [
  "/api/remediate",
  "/api/aria/actions",
  "/api/aria/stream",
  "/api/aria/predictions",
  "/api/aria/rca",
  "/api/aria/zero-trust",
  "/api/approvals",
  "/api/aria/finops",
  "/api/aria/ai-security",
  "/api/cloud/scan",
  "/api/cloud/cdr/events",
  "/api/dspm/assets",
  "/api/iac/scan",
  "/api/threatintel/lookup",
  "/api/k8s/audit",
  "/api/credentials",
  "/api/assessments",
  // Remediation (bounded). The edge grants the SECOPS tier; the precise
  // capability is enforced per operation in the BFF route, which is the only
  // layer that knows whether this is a read, a request or an approval.
  // requestRemediation and approveRemediation have different role sets and
  // apiRequiredRoles matches by path prefix alone, so it cannot tell them apart.
  "/api/remediation",
  // Internal E2 engine reads. Formerly open to any signed-in role; the E2
  // engine is never readable by read-only or customer roles.
  "/api/aria/audit-trail",
  "/api/aria/graph",
  "/api/aria/jobs",
  "/api/aria/status",
  "/api/aria/threat-intel",
];

// Operator-only surfaces: cross-tenant rollups, platform administration, the founder inbox,
// datasets. ADMIN is the highest role *inside a tenant*, so a customer's administrator holds it too;
// these routes therefore also require the session to belong to the platform tenant. (The per-handler
// checks only looked at the role, which let a customer admin read every tenant's commercial and
// pilot-health rows.)
// Also platform-only: /api/system-health (platform subsystem health, incl. /e2e), /api/email-logs (one Redis list of
// every tenant's outgoing mail) and /api/export (a single report file read from the server's disk, not scoped to a
// tenant). Their handlers were role-only checks, so a customer's ADMIN or SECOPS could reach them. All three are used
// only by legacy dashboard components that the beta gate already hides.
export const PLATFORM_ONLY_API = ["/api/scan", "/api/admin/", "/api/organizations", "/api/datasets", "/api/system-health", "/api/email-logs", "/api/export", "/api/marketing/leads"];

/**
 * API surfaces that are NOT released. They are refused at the BFF boundary for every caller, whatever the role or
 * tenant, until the feature is explicitly approved: the edge answers 404 before any session logic, and the route
 * handlers refuse again themselves. Hiding the UI is not disabling the feature (G-1), so the API stays closed.
 *   /api/guard: the LLM-guard proxy, policies, interactions and reports. Not approved for release.
 */
export const DISABLED_API = ["/api/guard"];

export function isDisabledApi(path: string): boolean {
  return DISABLED_API.some((p) => path === p || path.startsWith(p + "/"));
}

export function isPlatformOnlyApi(path: string): boolean {
  return PLATFORM_ONLY_API.some((p) => path === p.replace(/\/$/, "") || covers(path, p));
}

// The organisation's own audit trail (who did what, with actor emails and source
// IPs). The Go API scopes it to the caller's tenant through RLS but cannot tell a
// viewer from an auditor (its scopes are per tier, and AUTO carries audit:read for
// the evidence surfaces), so the role split lives here and must equal the
// `viewAuditTrail` capability in rbac.ts / rbac-roster.ts.
export const AUDIT_EVENTS_API = ["/api/audit/events"];
export const AUDIT_EVENTS_ROLES: Role[] = ["ADMIN", "SECOPS", "AUDITOR", "SOC_LEAD", "DEVSECOPS"];

// The Go API serves /api/audit-trail at its OPERATOR tier only (jitMiddleware(TierOperator, ...)); the roles that
// mint an OPERATOR token are these five (lib/jit-token.ts tierForRole). Every other role gets 403 from Go, so the
// edge refuses them first. Keep equal to the Go tier mapping.
export const AUDIT_TRAIL_API = ["/api/audit-trail"];
export const AUDIT_TRAIL_ROLES: Role[] = ["ADMIN", "SECOPS", "SOC_LEAD", "DEVSECOPS", "CLOUD_ENGINEER"];

// API paths requiring ADMIN, SECOPS, or AUDITOR (read-only compliance).
export const AUDITOR_API = [
  "/api/findings",
  "/api/ownership-rules",
  "/api/reports",        // list and download: the exportReports roster; generating is a MUTATION_POLICY entry
  "/api/drift",          // drift read back from the retained results
  "/api/cloud/resources",
  "/api/aws/ai-assets",
  "/api/aws/security-graph",
  "/api/aws/attack-paths",
  "/api/aws/identities",
  "/api/cloud/graph",
  "/api/cloud/attack-paths",
  "/api/cloud/ciem",
  "/api/cloud/cwpp",
  "/api/cloud/kspm",
  "/api/k8s/coverage",
  "/api/k8s/clusters",
  "/api/cloud/dspm",
  "/api/cloud/vulnerabilities",
  "/api/cloud/threats",
  "/api/threats",
  "/api/cloud/cdr",
  "/api/cloud/cnapp/summary",
  "/api/cloud/engine-coverage",
  "/api/cloud/problems",
  "/api/cloud/inventory",
  "/api/cloud/package-vulnerabilities",
  "/api/cloud/containers",
  "/api/compliance/score",
  "/api/compliance/controls",
  "/api/compliance/custom-frameworks",
  "/api/compliance/evidence-package",
  "/api/assurance/control-posture",
  "/api/assurance/ledger",
  "/api/assurance/verify",
  "/api/assurance/evidence",
  // Product control surfaces (Phase 4D). Read-only, tenant-scoped server-side.
  // AUDITOR_API grants exactly the ten roles the roster gives viewControls, so
  // this list and lib/rbac.ts agree. apiRequiredRoles fails closed, so an
  // unlisted route 403s — these must be named here to be reachable at all.
  "/api/controls",
  "/api/verification-runs",
  "/api/cloud-accounts",
  // Risk exceptions (ADR-002). Reading is the viewControls roster; writing is MUTATION_POLICY below.
  "/api/exceptions",
  // Evidence (Phase 4E). AUDITOR_API is the right list for it twice over: the
  // roster grants viewEvidence to the same roles as viewControls, and reading a
  // chain of custody is an auditor's action.
  "/api/evidence",
  // Extended scans (engine-neutral; integration contract sections 0b and 4): reading history, results, coverage and exports
  // is scan:read, held by every tenant role; the same ten roles as findings. Starting or cancelling is a
  // MUTATION_POLICY entry (ADMIN, SECOPS).
  "/api/scans",
  "/api/engines",
  // Code security: read with findings; submitting code is a MUTATION_POLICY entry.
  "/api/code",
];

// API paths accessible to ANY authenticated role. These are self-service
// account routes, telemetry sinks, and broadly-readable feature endpoints that
// intentionally have no role restriction. Listing them EXPLICITLY (rather than
// relying on a default) is what lets the router below fail closed: anything not
// named in one of these lists is denied. When adding a new /api route, classify
// it into exactly one list — an unlisted route returns 403 by design.
export const AUTHENTICATED_API = [
  // self-service account management (a user acting on their own account)
  "/api/auth/account",
  "/api/auth/me",
  "/api/auth/mfa",
  "/api/auth/password",
  "/api/auth/reset-password",
  "/api/sessions", // where one is signed in: the Go API answers with, and ends, only the caller's own sessions
  // telemetry / platform sinks
  "/api/audit/client-event",
  "/api/telemetry",
  "/api/notifications",
  "/api/feedback",
  "/api/version",
  "/api/system-health",             // NOTE: handler enforces ADMIN, but kept here
                                    // because /api/system-health/e2e (a sub-path)
                                    // is intentionally any-auth; prefix-matching
                                    // can't split them. Handler is the real gate.
  "/api/email-logs",
  "/api/usage",
  "/api/onboarding/status", // tenant from the session, returns checklist booleans only (no tenant data)
  // broadly-readable feature endpoints (current behaviour preserved; candidates
  // for per-route tightening in a later milestone)
  "/api/age/graph",
  "/api/alert-routes",
  "/api/alert-deliveries", // delivery status of the tenant's alerts (Go tier AUTO); redrive is a MUTATION_POLICY entry
  "/api/api-keys",
  "/api/export",
];

/**
 * Mutating methods on these routes need more than the route's read policy.
 * Listing stays with the read policy below; POST/PUT/PATCH/DELETE require the
 * roles here. Matches the dashboard pages that manage them
 * (/dashboard/alert-routes: ADMIN, SECOPS; /dashboard/api-keys: ADMIN).
 */
export const MUTATION_POLICY: Array<{ prefix: string; roles: Role[] }> = [
  { prefix: "/api/alert-routes", roles: ["ADMIN", "SECOPS"] },
  { prefix: "/api/api-keys",     roles: ["ADMIN"] },
  // Sending an undelivered alert again may duplicate it at the destination: an administrator's decision (the Go API
  // also needs MFA). Reading delivery status stays with the read policy.
  { prefix: "/api/alert-deliveries", roles: ["ADMIN"] },
  // Generating a report writes a permanent record. The operator tier the Go API requires is exactly
  // these roles (the same set that may run a verification); reading and downloading is wider (exportReports).
  { prefix: "/api/reports",      roles: ["ADMIN", "SECOPS", "SOC_LEAD", "DEVSECOPS", "CLOUD_ENGINEER"] },
  // Switching an automated fix on for the organisation is an administrator's decision (the Go API also needs MFA).
  // Reading what is on or off is not here: it stays with the remediation read surface.
  { prefix: "/api/remediation/actions", roles: ["ADMIN"] },
  // Connecting, editing or disconnecting a cloud account (stored credentials) is an administrator's decision
  // (manageCloudAccounts). Testing an existing connection stays with the operator roles the read policy admits;
  // the first matching entry wins, so the narrower /test prefix is listed before the general one. Found by the
  // 2026-11-15 staging acceptance: a SECOPS POST /api/credentials reached the handler (400) instead of a 403.
  { prefix: "/api/credentials/test", roles: ["ADMIN", "SECOPS", "SOC_LEAD", "DEVSECOPS", "RED_TEAMER", "FINOPS_ANALYST", "CLOUD_ENGINEER"] },
  { prefix: "/api/credentials", roles: ["ADMIN"] },
  // Remediation governance (ADR-003): manageRemediationPolicy and operateKillSwitch in rbac.ts, the same roles the Go
  // API enforces. Rollback (/api/remediation/{id}/rollback) has its id before the verb, so like approve and execute it
  // is narrowed to approveRemediation in the BFF route.
  { prefix: "/api/remediation/policies", roles: ["ADMIN"] },
  { prefix: "/api/remediation/kill-switch", roles: ["ADMIN", "SECOPS"] },
  // Starting or cancelling an extended scan (scan:write) is ADMIN or SECOPS. Reading stays with the read policy.
  { prefix: "/api/scans", roles: ["ADMIN", "SECOPS"] },
  // Connecting GitHub, the merge policy and letting a pull request through. Before "/api/code": the first match counts.
  { prefix: "/api/code/github", roles: ["ADMIN"] },
  // Licence rules: ADMIN + MFA in Go. Before "/api/code": the first match counts.
  { prefix: "/api/code/license-policy", roles: ["ADMIN"] },
  // Submitting code to be checked is the viewIaC roster (rbac.ts).
  { prefix: "/api/code", roles: ["ADMIN", "SECOPS", "SOC_LEAD", "DEVSECOPS"] },
  // Recording, approving and revoking an accepted risk is the manageExceptions roster (rbac.ts); the Go API
  // enforces the same three roles and also refuses self-approval.
  { prefix: "/api/exceptions", roles: ["ADMIN", "SECOPS", "SOC_LEAD"] },
  { prefix: "/api/compliance/custom-frameworks", roles: ["ADMIN"] },
];

// Who approved and ran a fix: the roles that decide a fix plus AUDITOR, read only. Equals
// viewRemediationEvidence in rbac.ts. The id comes before the verb, so this one is a pattern, not a prefix.
const REMEDIATION_EVIDENCE_API = /^\/api\/remediation\/[^/?]+\/evidence(\?|$)/;
export const REMEDIATION_EVIDENCE_ROLES: Role[] = ["ADMIN", "SECOPS", "SOC_LEAD", "AUDITOR"];

// Assigning a finding is the manageExceptions roster, as is listing who can be assigned. The id comes before the verb.
const FINDING_ASSIGNEES_API = /^\/api\/findings\/assignees(\/|\?|$)/;
const FINDING_OWNERSHIP_API = /^\/api\/findings\/[^/?]+\/ownership(\/|\?|$)/;
const FINDING_ASSIGNER_ROLES: Role[] = ["ADMIN", "SECOPS", "SOC_LEAD"];

// Method-strict routes matching the Go API tiers: non-matching methods fall through to "deny".
const INDIA_COVERAGE_API = "/api/compliance/india-coverage";
const OPERATOR_POST_ONLY_API = [
  "/api/codescan/hcl",
  "/api/codetocloud",
  "/api/configdiff",
  "/api/iacpatch/preview",
  "/api/investigation",
  "/api/k8s/images",
  "/api/supplychain/evaluate",
];
const OPERATOR_POST_ROLES: Role[] = [
  "ADMIN", "SECOPS", "SOC_LEAD", "DEVSECOPS", "RED_TEAMER", "FINOPS_ANALYST", "CLOUD_ENGINEER",
];
const AUDITOR_GET_ROLES: Role[] = [
  "ADMIN", "SECOPS", "AUDITOR", "SOC_LEAD", "DEVSECOPS", "CLOUD_ENGINEER", "RED_TEAMER", "FINOPS_ANALYST", "CLIENT", "VIEWER",
];
// The rules that say who owns which resources are read with findings and changed by the same roster.
const OWNERSHIP_RULES_API = "/api/ownership-rules";
// The deadline policy is read with findings and set by ADMIN.
const FINDING_SLA_POLICY_API = "/api/findings/sla-policy";
// Threat detections are read with findings; a status is changed by those who may assign a finding, the retention by ADMIN (Go also asks for MFA).
const THREAT_DETECTIONS_API = "/api/threats/detections";
const THREAT_SETTINGS_API = "/api/threats/settings";
// Finding AI explanation settings are read with findings and changed by ADMIN (Go also asks for MFA).
const FINDING_AI_SETTINGS_API = "/api/findings/ai-settings";

const SAFE_METHODS = new Set(["GET", "HEAD"]);
const isSafeMethod = (method: string) => SAFE_METHODS.has(method.toUpperCase());

/**
 * DESIGNER (future design-review account) is deny-by-default on the API as
 * well as on pages: only these routes, only these methods. Its own session
 * and account housekeeping, plus GET on the product read surfaces. No E2,
 * credentials, users, alert routes, API keys, remediation, approvals, scans,
 * verification runs, exports or admin routes.
 */
export const DESIGNER_API: Array<{ prefix: string; methods: string[] }> = [
  { prefix: "/api/auth/me",             methods: ["GET"] },
  { prefix: "/api/auth/account",        methods: ["GET"] },
  { prefix: "/api/auth/mfa",            methods: ["GET", "POST"] },
  { prefix: "/api/auth/password",       methods: ["POST"] },
  { prefix: "/api/auth/reset-password", methods: ["POST"] },
  { prefix: "/api/version",             methods: ["GET"] },
  { prefix: "/api/telemetry",           methods: ["POST"] },
  { prefix: "/api/audit/client-event",  methods: ["POST"] },
  { prefix: "/api/controls",            methods: ["GET"] },
  { prefix: "/api/findings",            methods: ["GET"] },
  { prefix: "/api/evidence",            methods: ["GET"] },
  { prefix: "/api/verification-runs",   methods: ["GET"] },
  { prefix: "/api/assurance",           methods: ["GET"] },
  { prefix: "/api/compliance",          methods: ["GET"] },
  { prefix: "/api/cloud-accounts",      methods: ["GET"] },
  { prefix: "/api/exceptions",          methods: ["GET"] },
];

const matches = (path: string, prefix: string) => path === prefix || path.startsWith(prefix + "/") || path.startsWith(prefix + "?");
// A list entry covers the path itself and anything beneath it, never a sibling that merely shares leading characters
// ("/api/export" must not cover "/api/exporter"). An entry written with a trailing slash covers what is under it.
const covers = (path: string, entry: string) =>
  entry.endsWith("/") ? path === entry.slice(0, -1) || path.startsWith(entry) : matches(path, entry);

/**
 * apiRequiredRoles — the single authorization policy for every /api route.
 *
 * Returns:
 *   "public" — no auth required
 *   Role[]   — authenticated AND role must be in the list
 *   "any"    — authenticated, any role (explicitly listed)
 *   "deny"   — no policy matched → FAIL CLOSED (Batch 2.1). Previously this
 *              returned "any" (implicit default-allow); an unclassified route
 *              is now denied even to authenticated users.
 *
 * `method` defaults to GET, so read callers keep the read policy; a mutating
 * method on a MUTATION_POLICY route gets that stricter list.
 */
export function apiRequiredRoles(path: string, method = "GET"): Role[] | "any" | "public" | "deny" {
  if (isDisabledApi(path)) return "deny"; // not released: no role, however privileged, may call it
  if (PUBLIC_API.some(p => covers(path, p)))   return "public";
  if (covers(path, INDIA_COVERAGE_API)) return isSafeMethod(method) ? AUDITOR_GET_ROLES : "deny";
  if (OPERATOR_POST_ONLY_API.some(p => covers(path, p))) return isSafeMethod(method) ? "deny" : OPERATOR_POST_ROLES;
  if (FINDING_ASSIGNEES_API.test(path) || (!isSafeMethod(method) && FINDING_OWNERSHIP_API.test(path))) return FINDING_ASSIGNER_ROLES;
  if (!isSafeMethod(method) && covers(path, OWNERSHIP_RULES_API)) return FINDING_ASSIGNER_ROLES;
  if (!isSafeMethod(method) && covers(path, FINDING_SLA_POLICY_API)) return ["ADMIN"];
  if (!isSafeMethod(method) && covers(path, THREAT_DETECTIONS_API)) return FINDING_ASSIGNER_ROLES;
  if (!isSafeMethod(method) && covers(path, THREAT_SETTINGS_API)) return ["ADMIN"];
  if (!isSafeMethod(method) && covers(path, FINDING_AI_SETTINGS_API)) return ["ADMIN"];
  if (!isSafeMethod(method)) {
    const guarded = MUTATION_POLICY.find(m => covers(path, m.prefix));
    if (guarded) return guarded.roles;
  } else if (REMEDIATION_EVIDENCE_API.test(path)) {
    return REMEDIATION_EVIDENCE_ROLES;
  }
  if (ADMIN_API.some(p => covers(path, p)))    return ["ADMIN"];
  if (ADMIN_SECOPS_API.some(p => covers(path, p))) return ["ADMIN", "SECOPS"];
  if (SECOPS_API.some(p => covers(path, p)))   return ["ADMIN", "SECOPS", "SOC_LEAD", "DEVSECOPS", "RED_TEAMER", "FINOPS_ANALYST", "CLOUD_ENGINEER"];
  if (AUDIT_EVENTS_API.some(p => covers(path, p))) return AUDIT_EVENTS_ROLES;
  if (AUDIT_TRAIL_API.some(p => covers(path, p))) return AUDIT_TRAIL_ROLES;
  if (AUDITOR_API.some(p => covers(path, p)))  return ["ADMIN", "SECOPS", "AUDITOR", "SOC_LEAD", "DEVSECOPS", "CLOUD_ENGINEER", "RED_TEAMER", "FINOPS_ANALYST", "CLIENT", "VIEWER"];
  if (AUTHENTICATED_API.some(p => covers(path, p))) return "any"; // authenticated, any role
  return "deny"; // Batch 2.1: fail closed — no policy matched
}

/**
 * Whether the edge must re-read the account's live state for this request instead of trusting its short liveness
 * cache: every mutation, and every read of an ADMIN or ADMIN/SECOPS surface. Those BFF routes act on Go with the
 * service key and trust the cookie's role, so a cached "live" verdict let a just-demoted or MFA-reset administrator's
 * old cookie list users, invite an ADMIN, promote another user and reset passwords for up to the cache TTL. Ordinary
 * reads keep the cache: the Go data routes refuse a voided session themselves (the token's `sat`).
 */
export function requiresFreshLiveness(path: string, method = "GET"): boolean {
  if (!isSafeMethod(method)) return true;
  return ADMIN_API.some(p => covers(path, p))
    || ADMIN_SECOPS_API.some(p => covers(path, p))
    || isPlatformOnlyApi(path)
    || FRESH_READ_API.some(p => covers(path, p));
}

/**
 * Reads that Go's `sat` check does NOT protect (they are served from the service key or from BFF-local stores, never
 * through a per-request JIT) and that a voided session must not get, so they are decided on a fresh lookup too:
 *   /api/auth/mfa      GET starts an enrolment: it replaces the account's pending TOTP secret in Go (service key) and
 *                      returns the new secret, so it is a state change behind a safe method.
 *   /api/notifications the in-app event feed (ADMIN and tenant keys in Redis); what it returns depends on the role claim.
 *   /api/usage         tenant plan, usage counters and history (Redis + the service-key plan lookup).
 *   /api/feedback      the tenant's feedback inbox: other users' messages and emails.
 * Platform-only surfaces (isPlatformOnlyApi) are fresh as well: some are classified "any role" because a handler
 * enforces the role, which the cached verdict cannot see. Self-reads (/api/auth/me, /api/auth/account) stay cached.
 */
export const FRESH_READ_API = ["/api/auth/mfa", "/api/notifications", "/api/usage", "/api/feedback"];

/**
 * The full decision for a signed-in role: the route policy, and for DESIGNER
 * its own allowlist on top (DESIGNER is never granted a route just because it
 * is open to "any" role). middleware.ts enforces this; the edge and the Go API
 * still decide independently.
 */
export function roleMayCallApi(role: string | null | undefined, path: string, method = "GET"): boolean {
  const required = apiRequiredRoles(path, method);
  if (required === "public") return true;
  if (!role || required === "deny") return false;
  if (role === "DESIGNER") {
    if (required === FINDING_ASSIGNER_ROLES) return false; // beneath /api/findings, but not a product read
  if (covers(path, "/api/compliance/evidence-package") || covers(path, "/api/compliance/custom-frameworks")) return false; // never granted to DESIGNER
    if (covers(path, FINDING_AI_SETTINGS_API)) return false; // settings are not a finding read
    const m = method.toUpperCase();
    return DESIGNER_API.some(d => matches(path, d.prefix) && d.methods.includes(m));
  }
  if (required === "any") return true;
  return (required as string[]).includes(role);
}
