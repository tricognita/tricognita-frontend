/**
 * middleware.ts — Tricognita CSPM Edge Auth Guard (Next.js 16)
 *
 * Next.js requires this file to be named middleware.ts and export
 * a function named 'middleware' (or default) to be picked up.
 *
 * Covers ALL protected routes:
 *   - /dashboard/* pages (auth + RBAC page guard)
 *   - /api/* routes except public ones (auth + RBAC API guard → 401/403 JSON)
 *
 * Role hierarchy: ADMIN > SECOPS > AUDITOR > VIEWER
 *
 * Public (no auth):
 *   /login, /register, /api/auth/login, /api/auth/register,
 *   /api/auth/logout, /api/healthz
 */

import { NextRequest, NextResponse } from "next/server";
import { verifySession, verifySessionOutcome, isRoleAllowed, sessionCookieName } from "@/lib/auth";
import { apiRequiredRoles, roleMayCallApi, isPlatformOnlyApi, isDisabledApi, requiresFreshLiveness } from "@/lib/api-authz";
import { PLATFORM_TENANT } from "@/lib/tenant-assign";
import { isPlatformOnlyPage } from "@/lib/dashboard-authz";
import { legacyDecision, legacyDemoEnabled, UNAVAILABLE_PATH } from "@/lib/legacy-gate";
import { buildAllowedOrigins, isOriginAllowed } from "@/lib/csrf-origins";
import { ENROL_PAGE, enrolOnlyMayCallApi, enrolOnlyMayViewPage } from "@/lib/mfa-enrol";
import { liveCheck, livenessDecidedByHandler } from "@/lib/session-live";
import { routeModule, moduleAllowed } from "@/lib/modules";
import { customRoleAllows, customRoleUsable } from "@/lib/custom-roles";
import { requestIdFromHeaders, REQUEST_ID_HEADER } from "@/lib/request-id";
import { clearedAuthCookieHeaders } from "@/lib/session-clear";

// ── Security headers added to every response ─────────────────────────────────
//
// NOTE: the primary security headers — including an enforcing
// Content-Security-Policy, COOP, CORP, HSTS and Permissions-Policy — are set
// site-wide in next.config.ts:headers(), which (unlike this middleware) applies
// to ALL routes including the marketing pages. The duplicate subset below is a
// defence-in-depth belt-and-braces for the middleware-matched routes.

function sec(res: NextResponse): NextResponse {
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (process.env.NODE_ENV === "production") {
    res.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
  }
  return res;
}

// ── CSRF defense — same-origin guard for state-changing API requests ─────────
//
// The allowlist itself (production defaults + an opt-in, non-production-only
// CSRF_DEV_ORIGINS) lives in lib/csrf-origins.ts, which is unit tested
// directly — see test-csrf-origins.ts. Built once at module load, matching
// the original hardcoded Set's behaviour.
const ALLOWED_ORIGINS = buildAllowedOrigins();
function originAllowed(req: NextRequest): boolean {
  const m = req.method;
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return true;
  const origin = req.headers.get("origin");
  // Non-browser machine callers targeting /api/v1/* with an API key (and no browser session cookie or Origin) are
  // authenticated solely by tck_... key on the Go backend, not cookies, so CSRF does not apply. Any browser Origin
  // header is still checked against ALLOWED_ORIGINS.
  if (
    !origin &&
    req.nextUrl.pathname.startsWith("/api/v1/") &&
    !req.cookies.get(sessionCookieName())?.value &&
    (Boolean(req.headers.get("x-api-key")) || /^Bearer\s+/i.test(req.headers.get("authorization") ?? ""))
  ) {
    return true;
  }
  // GitHub sends no Origin. Its deliveries are authenticated by their signature, never by a cookie.
  if (!origin && m === "POST" && req.nextUrl.pathname === "/api/integrations/github/webhook") return true;
  return isOriginAllowed(origin, ALLOWED_ORIGINS);
}

// ── Main proxy handler ────────────────────────────────────────────────────────

export async function middleware(req: NextRequest): Promise<NextResponse> {
  const { pathname } = req.nextUrl;
  const isApi = pathname.startsWith("/api/");
  const isDashboard = pathname.startsWith("/dashboard") || pathname.startsWith("/onboarding");

  // Internal design-validation pages (/dev/*) render component/mock scenarios,
  // never customer data. They must not be reachable in production (QA F-WEB4).
  if (pathname.startsWith("/dev")) {
    if (process.env.NODE_ENV === "production") {
      return sec(new NextResponse(null, { status: 404 }));
    }
    return sec(NextResponse.next());
  }

  // ── API routes ──────────────────────────────────────────────────────────────
  if (isApi) {
    if (!originAllowed(req)) {
      return sec(NextResponse.json({ error: "bad_origin" }, { status: 403 }));
    }
    // Surfaces that are not released answer 404 to everyone, before any session logic, so they cannot be probed.
    if (isDisabledApi(pathname)) {
      return sec(NextResponse.json({ error: "not_found" }, { status: 404, headers: { "Cache-Control": "no-store" } }));
    }
    const required = apiRequiredRoles(pathname, req.method);

    // Public API — pass through
    if (required === "public") {
      const res = sec(NextResponse.next());
      // The sign-on callback's address carries the provider's code: send no referrer from it.
      if (pathname === "/api/auth/sso/callback") res.headers.set("Referrer-Policy", "no-referrer");
      return res;
    }

    // Require valid session
    const token = req.cookies.get(sessionCookieName())?.value;
    const { session, reason } = await verifySessionOutcome(token);

    // Fail-closed revocation (REVOCATION_FAIL_CLOSED, the production policy): when the revocation store cannot be
    // asked, nothing is let through, but the answer is 503 + Retry-After, not a 401 that looks like a sign-out.
    if (!session && reason === "revocation_unavailable") {
      return sec(NextResponse.json(
        { error: "revocation_unavailable", message: "Session checks are temporarily unavailable. Try again shortly." },
        { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "5" } }
      ));
    }
    if (!session) {
      return sec(NextResponse.json(
        { error: "unauthenticated", message: "Valid session required. Please log in." },
        { status: 401 }
      ));
    }

    // Is this still the account's CURRENT session? The Go data routes refuse a voided session themselves, but the BFF
    // identity and admin routes use the service key, so without this check a demoted, deactivated or password-reset
    // account's old cookie kept working there until it expired. Sign-out is exempt so a dead session can still clear
    // its cookies. A Go outage is 503 (not a sign-out), like /api/auth/me.
    if (process.env.IDENTITY_SOURCE === "postgres" && pathname !== "/api/auth/logout" && !livenessDecidedByHandler(pathname)) {
      // Mutations and administrative surfaces are decided on a lookup made for this request: the short cache would
      // let a just-demoted or MFA-reset administrator's old cookie keep acting until it expired.
      const startedAt = Date.now();
      const { liveness: live, profile } = await liveCheck({ email: session.email, role: session.role, iat: session.iat }, undefined, Date.now(), {
        fresh: requiresFreshLiveness(pathname, req.method),
      });
      if (live === "revoked") {
        return sec(new NextResponse(JSON.stringify({ error: "session_revoked", reason: "session_revoked" }), {
          status: 401,
          headers: clearedAuthCookieHeaders(),
        }));
      }
      if (live === "unavailable") {
        // The identity service could not be asked inside the retry budget (lib/session-live.ts). Say so with an id the
        // operator can find: a log line and the same id in the body and the header.
        const requestId = requestIdFromHeaders(req.headers);
        const failure = {
          ts: new Date().toISOString(), level: "error", msg: "identity_unavailable", request_id: requestId,
          path: pathname, method: req.method, elapsed_ms: Date.now() - startedAt,
        };
        console.error(JSON.stringify(failure));
        return sec(NextResponse.json(
          { error: "identity_unavailable", message: "The identity service is not reachable right now. Try again in a moment.", requestId },
          { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "5", [REQUEST_ID_HEADER]: requestId } },
        ));
      }
      // Module authorization (RC-3 P0-3): the live grant decides, never the client's menu. The Go API applies the same
      // rule from the database on its own routes; this refuses before the call is forwarded.
      const needed = routeModule(pathname);
      if (needed && !moduleAllowed(profile?.role ?? session.role, profile?.modules ?? null, needed)) {
        return sec(NextResponse.json(
          { error: "module_not_permitted", message: `Your account does not have the ${needed} module.`, module: needed },
          { status: 403, headers: { "Cache-Control": "no-store" } },
        ));
      }
      // A custom role narrows the user's built-in role. Same live grant, same rule in the Go API.
      const held = profile?.customRole ?? null;
      if (held && !customRoleAllows(profile?.role ?? session.role, held, req.method, pathname)) {
        const usable = customRoleUsable(profile?.role ?? session.role, held);
        return sec(NextResponse.json(
          usable
            ? { error: "custom_role_refused", message: "Your role does not include this. Ask an administrator of your organisation." }
            : { error: "custom_role_unavailable", message: "Your role is no longer valid. Ask an administrator of your organisation to give you a new one." },
          { status: 403, headers: { "Cache-Control": "no-store" } },
        ));
      }
    }

    // Block API access for bootstrap sessions until rotation completes
    if (session.mustReset) {
      const allow =
        pathname === "/api/auth/reset-password" ||
        pathname === "/api/auth/me" ||
        pathname === "/api/auth/logout";
      if (!allow) {
        return sec(NextResponse.json(
          { error: "password_reset_required", message: "Rotate your bootstrap password before using the API." },
          { status: 403 }
        ));
      }
    }

    // Password right, but a new authenticator must be enrolled first (after an MFA reset):
    // enrol, see yourself, sign out, nothing else. The Go API refuses these tokens as well.
    if (session.mfaEnrol && !enrolOnlyMayCallApi(pathname, session.mustReset === true && process.env.IDENTITY_SOURCE === "postgres")) {
      return sec(NextResponse.json(
        { error: "mfa_enrolment_required", message: "Set up two-step sign-in before using the API." },
        { status: 403 }
      ));
    }

    // Fail closed: a route with no authorization policy is denied even to a
    // valid session. This is the Batch 2.1 default-deny backstop — a new /api
    // route that nobody classified will 403 here rather than silently allow.
    if (required === "deny") {
      return sec(NextResponse.json(
        {
          error: "forbidden",
          message: "This resource has no authorization policy and is denied by default. Classify it in lib/api-authz.ts.",
        },
        { status: 403 }
      ));
    }

    // Check role (and method: mutations on alert routes / API keys need a
    // privileged role; DESIGNER is limited to its own allowlist).
    if (!roleMayCallApi(session.role, pathname, req.method)) {
      return sec(NextResponse.json(
        {
          error: "forbidden",
          message: Array.isArray(required)
            ? `Your role '${session.role}' cannot access this resource. Required: ${required.join(" or ")}.`
            : `Your role '${session.role}' cannot access this resource.`,
        },
        { status: 403 }
      ));
    }

    // Operator-only surfaces need the platform tenant as well as ADMIN.
    if (isPlatformOnlyApi(pathname) && session.tenantId !== PLATFORM_TENANT) {
      return sec(NextResponse.json(
        { error: "forbidden", message: "This resource is available to the platform operator only." },
        { status: 403 }
      ));
    }

    // Pass through — inject user context headers for route handlers
    const res = NextResponse.next();
    res.headers.set("x-user-email", session.email);
    res.headers.set("x-user-role",  session.role);
    return sec(res);
  }

  // ── Dashboard pages ─────────────────────────────────────────────────────────
  if (isDashboard) {
    const token = req.cookies.get(sessionCookieName())?.value;
    const { session, reason } = await verifySessionOutcome(token);

    if (!session && reason === "revocation_unavailable") {
      return sec(new NextResponse("Session checks are temporarily unavailable. Try again shortly.", {
        status: 503,
        headers: { "Cache-Control": "no-store", "Retry-After": "5", "Content-Type": "text/plain; charset=utf-8" },
      }));
    }
    if (!session) {
      const url = req.nextUrl.clone();
      url.pathname = "/login";
      url.searchParams.set("next", pathname);
      return NextResponse.redirect(url);
    }

    if (!isRoleAllowed(pathname, session.role)) {
      const url = req.nextUrl.clone();
      url.pathname = "/dashboard";
      url.searchParams.set("denied", pathname);
      return NextResponse.redirect(url);
    }

    // Operator consoles are the platform tenant's alone, whatever the role.
    if (isPlatformOnlyPage(pathname) && session.tenantId !== PLATFORM_TENANT) {
      const url = req.nextUrl.clone();
      url.pathname = "/dashboard";
      url.searchParams.set("denied", pathname);
      return NextResponse.redirect(url);
    }

    // ── Password Reset Force ────────────────────────────────────────────────
    if (session.mustReset && pathname !== "/reset-password") {
      const url = req.nextUrl.clone();
      url.pathname = "/reset-password";
      return NextResponse.redirect(url);
    }

    // ── Forced MFA enrolment (after a reset): only the account security page ──
    if (session.mfaEnrol && !enrolOnlyMayViewPage(pathname)) {
      const url = req.nextUrl.clone();
      url.pathname = ENROL_PAGE;
      url.search = "";
      return sec(NextResponse.redirect(url));
    }

    // ── Legacy dashboard allow-list ─────────────────────────────────────────
    // Pre-Phase-1 pages can render synthetic demo data. One allow-list
    // (lib/legacy-gate.ts) decides for every /dashboard path: product pages and
    // platform operator consoles pass, legacy pages with a product equivalent
    // redirect there, the rest get the explicit "not available in this beta" page.
    // Runs after sign-in, RBAC and the forced password reset, so none of those change.
    const legacy = legacyDecision(pathname, legacyDemoEnabled());
    if (legacy.kind === "redirect") {
      const url = req.nextUrl.clone();
      url.pathname = legacy.to;
      url.search = "";
      return sec(NextResponse.redirect(url));
    }
    if (legacy.kind === "unavailable") {
      const url = req.nextUrl.clone();
      url.pathname = UNAVAILABLE_PATH;
      url.search = "";
      url.searchParams.set("path", pathname);
      return sec(NextResponse.rewrite(url));
    }

    // ── Product front door ──────────────────────────────────────────────────
    // /dashboard is the address every sign-in lands on, and it still resolves
    // to the pre-Phase-1 dashboard. Send it to the product Overview instead, so
    // the authenticated journey starts in the product rather than beside it.
    //
    // Placed last in this block on purpose: sign-in, authorization and the
    // forced password reset all run first, so none of their behaviour changes —
    // an unauthenticated visitor still goes to /login with ?next=/dashboard.
    //
    // No loop: /dashboard/overview matches no ROLE_ROUTES prefix and
    // isRoleAllowed() defaults to allow, so the denial redirect above can never
    // bounce it back here. Adding a ROLE_ROUTES rule that denies
    // /dashboard/overview would break that invariant.
    if (pathname === "/dashboard") {
      const url = req.nextUrl.clone();
      url.pathname = "/dashboard/overview";
      return sec(NextResponse.redirect(url));
    }

    const res = NextResponse.next();
    res.headers.set("x-user-email", session.email);
    res.headers.set("x-user-role",  session.role);
    return sec(res);
  }

  // ── Login/register — redirect to dashboard if already logged in ─────────────
  if (pathname === "/login" || pathname === "/register") {
    const token = req.cookies.get(sessionCookieName())?.value;
    if (token) {
      const session = await verifySession(token);
      if (session) return NextResponse.redirect(new URL("/dashboard", req.url));
    }
  }

  return sec(NextResponse.next());
}

export const config = {
  matcher: [
    "/dashboard/:path*",
    "/onboarding/:path*",
    "/onboarding",
    "/api/:path*",
    "/dev/:path*",
    "/login",
    "/register",
  ],
};
