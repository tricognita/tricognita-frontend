import { auditOwnCredentialEvent } from "@/lib/server-audit";
import { type Role, signSession, signRefreshToken, verifySession, sessionCookieName, sessionCookieOptions, refreshCookieName, refreshCookieOptions } from "@/lib/auth";
import { verifyPassword, touchLogin } from "@/lib/users";
import { verifyViaGo, isIdentityServiceUnavailable } from "@/lib/identity-client";
import { checkLimit, recordFailure, clearOnSuccess } from "@/lib/rate-limit";
import { resolveClientIp, UNATTRIBUTED } from "@/lib/client-ip";
import { verifyMFAToken } from "@/lib/mfa";
import { recordEvent } from "@/lib/datasets";
import { legacyRefreshCookieClear } from "@/lib/session-clear";
import { storeRefreshToken, recordSecurityEvent, revocationFailClosed } from "@/lib/token-store";
import { isPlausibleEmail } from "@/lib/email-format";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Maximum body size: 2 KB. Prevents payload flooding.
const MAX_BODY_BYTES = 2 * 1024;


// Failures per minute from callers with no trusted address, all counted together (attributed callers use the default cap).
const UNATTRIBUTED_IP_MAX_FAILURES = 300;

function rateLimitResponse(retryAfter: number): Response {
  return new Response(
    JSON.stringify({ error: "rate_limited", retryAfterSeconds: retryAfter }),
    {
      status: 429,
      headers: {
        "Content-Type": "application/json",
        "Retry-After":  String(retryAfter),
      },
    }
  );
}

function requestId(req: Request): string {
  return req.headers.get("x-request-id") ?? crypto.randomUUID();
}

export async function POST(req: Request): Promise<Response> {
  const rid = requestId(req);

  // ── Body size guard ──────────────────────────────────────────────────────────
  const contentLength = Number(req.headers.get("content-length") ?? 0);
  if (contentLength > MAX_BODY_BYTES) {
    return new Response(
      JSON.stringify({ error: "payload_too_large" }),
      { status: 413, headers: { "Content-Type": "application/json", "X-Request-ID": rid } }
    );
  }

  // ── Parse body ───────────────────────────────────────────────────────────────
  let body: { email?: string; password?: string; mfaCode?: string; recoveryCode?: string; [k: string]: unknown };
  try {
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) {
      return new Response(
        JSON.stringify({ error: "payload_too_large" }),
        { status: 413, headers: { "Content-Type": "application/json", "X-Request-ID": rid } }
      );
    }
    body = JSON.parse(text);
  } catch {
    return new Response(
      JSON.stringify({ error: "invalid_json" }),
      { status: 400, headers: { "Content-Type": "application/json", "X-Request-ID": rid } }
    );
  }

  // ── Reject unknown fields (strict schema) ────────────────────────────────────
  const ALLOWED = new Set(["email", "password", "mfaCode", "recoveryCode"]);
  const unknown = Object.keys(body).filter(k => !ALLOWED.has(k));
  if (unknown.length > 0) {
    return new Response(
      JSON.stringify({ error: "unknown_fields", fields: unknown }),
      { status: 400, headers: { "Content-Type": "application/json", "X-Request-ID": rid } }
    );
  }

  // ── Field validation ─────────────────────────────────────────────────────────
  const email    = (typeof body.email    === "string" ? body.email    : "").trim().toLowerCase();
  const password =  typeof body.password === "string" ? body.password : "";

  if (!isPlausibleEmail(email)) {
    return new Response(
      JSON.stringify({ error: "invalid_email" }),
      { status: 400, headers: { "Content-Type": "application/json", "X-Request-ID": rid } }
    );
  }
  if (password.length < 8 || password.length > 128) {
    return new Response(
      JSON.stringify({ error: "invalid_password" }),
      { status: 400, headers: { "Content-Type": "application/json", "X-Request-ID": rid } }
    );
  }

  // ── Rate limiting (IP + email keys, both must pass) ──────────────────────────
  // A caller we cannot attribute (no trusted proxy header) shares ONE address bucket with every other such caller, so
  // the strict per-address cap would let anyone lock all of them out. They get a high shared cap instead; the per-account
  // key below is what stops guessing, and an honest success must not wipe the shared bucket.
  const ip       = resolveClientIp(req.headers).ip;
  const attributed = ip !== UNATTRIBUTED;
  const ipMax    = attributed ? undefined : UNATTRIBUTED_IP_MAX_FAILURES;
  const ipKey    = `ip:${ip}`;
  const emailKey = `email:${email}`;

  const ipCheck = await checkLimit(ipKey, Date.now(), ipMax);
  if (!ipCheck.allowed) return rateLimitResponse(ipCheck.retryAfterSeconds);
  const emailCheck = await checkLimit(emailKey);
  if (!emailCheck.allowed) return rateLimitResponse(emailCheck.retryAfterSeconds);

  // ── Credential verification ──────────────────────────────────────────────────
  // F1.4 (Option B): when IDENTITY_SOURCE=postgres, verify against the Go
  // Identity API (Postgres-backed); otherwise use the legacy BFF store. The BFF
  // still issues the edge session in both cases. Default keeps the legacy store,
  // so production is unchanged until the migration validation gate passes.
  try {
    let user: {
      email: string; role: Role; tenantId: string; name: string; mustReset: boolean;
      mfaEnabled: boolean; mfaSecret?: string | null;
    } | null;
    let mfaVerified = false;
    let mfaEnrolRequired = false;
    let sessionsValidAfter = 0;
    const mfaCode = typeof body.mfaCode === "string" ? body.mfaCode : "";
    const recoveryCode = typeof body.recoveryCode === "string" ? body.recoveryCode.slice(0, 32) : "";

    if (process.env.IDENTITY_SOURCE === "postgres") {
      // Go checks password AND second factor; the TOTP secret never reaches this process.
      const r = await verifyViaGo(email, password, mfaCode || undefined, recoveryCode || undefined);
      if (r.kind === "mfa_required") {
        return new Response(
          JSON.stringify({ ok: true, mfa_required: true }),
          { status: 200, headers: { "Content-Type": "application/json", "X-Request-ID": rid } }
        );
      }
      if (r.kind === "recovery_locked") {
        return new Response(
          JSON.stringify({ error: "recovery_locked", message: "Too many incorrect recovery codes. Try again in 15 minutes or ask an administrator to reset your authenticator." }),
          { status: 429, headers: { "Content-Type": "application/json", "Retry-After": "900", "X-Request-ID": rid } }
        );
      }
      if (r.kind === "invalid_mfa_code") {
        await recordFailure(ipKey, Date.now(), ipMax);
        await recordFailure(emailKey);
        return new Response(
          JSON.stringify({ error: "invalid_mfa_code" }),
          { status: 401, headers: { "Content-Type": "application/json", "X-Request-ID": rid } }
        );
      }
      user = r.kind === "ok" ? r.identity : null;
      mfaVerified = r.kind === "ok" && r.identity.mfaVerified;
      mfaEnrolRequired = r.kind === "ok" && r.identity.mfaEnrolRequired === true;
      sessionsValidAfter = r.kind === "ok" ? r.identity.sessionsValidAfter : 0;
    } else {
      user = await verifyPassword(email, password);
    }
    if (!user) {
      await recordFailure(ipKey, Date.now(), ipMax);
      await recordFailure(emailKey);
      // Constant-time: same response regardless of whether email exists
      return new Response(
        JSON.stringify({ error: "invalid_credentials" }),
        { status: 401, headers: { "Content-Type": "application/json", "X-Request-ID": rid } }
      );
    }

    // ── MFA check (legacy store only; under Postgres Go has already done it) ─────
    if (process.env.IDENTITY_SOURCE !== "postgres" && user.mfaEnabled && user.mfaSecret) {
      if (!mfaCode) {
        return new Response(
          JSON.stringify({ ok: true, mfa_required: true }),
          { status: 200, headers: { "Content-Type": "application/json", "X-Request-ID": rid } }
        );
      }
      if (!verifyMFAToken(user.mfaSecret, mfaCode)) {
        await recordFailure(ipKey, Date.now(), ipMax);
        await recordFailure(emailKey);
        return new Response(
          JSON.stringify({ error: "invalid_mfa_code" }),
          { status: 401, headers: { "Content-Type": "application/json", "X-Request-ID": rid } }
        );
      }
      mfaVerified = true;
    }

    // ── Success path ───────────────────────────────────────────────────────────
    if (attributed) await clearOnSuccess(ipKey);
    await clearOnSuccess(emailKey);
    await touchLogin(email);

    // Bind access token to the client's User-Agent fingerprint
    const userAgent    = req.headers.get("user-agent") ?? "";
    // The session lineage's authentication time (Go contract §2): sat = max(now, sessions_valid_after), computed
    // once so both tokens carry the same value; every refresh copies it unchanged.
    const sat = Math.max(Math.floor(Date.now() / 1000), sessionsValidAfter);
    const accessToken  = await signSession(user.email, user.role, user.tenantId, userAgent, user.mustReset, mfaVerified, mfaEnrolRequired, sessionsValidAfter, Infinity, sat);

    // Organisation audit trail (hash-chained, tenant-scoped). The record is saved BEFORE any token leaves this process:
    // if it cannot be saved no session is issued (503). It is written with the new session's own sat and jti, because
    // no session cookie exists yet and the Go API refuses a user token without them.
    const signed = await verifySession(accessToken, "", false);
    const auditRefused = await auditOwnCredentialEvent(
      { email: user.email, tenantId: user.tenantId, role: user.role, sat: signed?.sat, jti: signed?.jti, mfa: mfaVerified },
      "auth.login",
      { mfa: mfaVerified, must_reset: user.mustReset, mfa_enrol_required: mfaEnrolRequired, ip },
      rid,
    );
    if (auditRefused) return auditRefused;

    const refreshToken = await signRefreshToken(user.email, user.role, user.tenantId, mfaVerified, sessionsValidAfter, undefined, sat);

    // Persist refresh token in Redis for server-side rotation + revocation. Under the fail-closed policy
    // (production) a sign-in whose refresh token cannot be registered is refused, with no cookies: the session
    // could not be rotated or revoked server-side. Outside it (local development without Redis) sign-in proceeds
    // and refresh simply is not available.
    try {
      await storeRefreshToken(refreshToken, {
        email:     user.email,
        role:      user.role,
        tenantId:  user.tenantId,
        accessJti: "",
        createdAt: Math.floor(Date.now() / 1000),
        ip,
        ua:        userAgent.slice(0, 200),
      });
    } catch {
      if (revocationFailClosed()) {
        return new Response(
          JSON.stringify({ error: "session_store_unavailable", message: "Sign-in is temporarily unavailable. Try again shortly." }),
          { status: 503, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Retry-After": "5", "X-Request-ID": rid } }
        );
      }
    }

    // Security telemetry
    recordSecurityEvent({
      type:  "login_success",
      email: user.email,
      tenantId: user.tenantId,
      ip, ua: userAgent,
      ts: new Date().toISOString(),
      data: { role: user.role },
    }).catch(() => {});

    // Fire-and-forget dataset event
    recordEvent(
      "user_login",
      { email: user.email, role: user.role },
      { success: true, ts: new Date().toISOString() },
      { source: "auth_login", user_email: user.email }
    ).catch(() => {});

    return new Response(
      JSON.stringify({ ok: true, email: user.email, role: user.role, name: user.name, ...(mfaEnrolRequired ? { mfa_enrol_required: true } : {}) }),
      {
        status: 200,
        headers: authCookieHeaders(rid, accessToken, refreshToken),
      }
    );
  } catch (err) {
    // The identity service could not answer (5xx, 429, timeout, unreachable): retryable, not an internal error.
    // The upstream status is logged server-side only.
    if (isIdentityServiceUnavailable(err)) {
      console.error(`[auth/login] rid=${rid} identity service unavailable (upstream ${err.upstreamStatus || "no response"})`);
      return new Response(
        JSON.stringify({ error: "identity_unavailable", message: "Sign-in is temporarily unavailable. Try again shortly." }),
        { status: 503, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "Retry-After": "5", "X-Request-ID": rid } }
      );
    }
    // NEVER expose internal error messages to the client — log server-side only
    console.error(`[auth/login] rid=${rid} internal error`);
    return new Response(
      JSON.stringify({ error: "internal_error" }),
      { status: 500, headers: { "Content-Type": "application/json", "X-Request-ID": rid } }
    );
  }
}

/** One Set-Cookie header per cookie (a comma-joined value is one cookie to a strict parser), plus the clearing of any
 *  refresh cookie left at the pre-/api/auth path by an older build. */
function authCookieHeaders(rid: string, accessToken: string, refreshToken: string): Headers {
  const h = new Headers({ "Content-Type": "application/json", "X-Request-ID": rid });
  h.append("Set-Cookie", `${sessionCookieName()}=${accessToken}; ${sessionCookieOptions()}`);
  h.append("Set-Cookie", `${refreshCookieName()}=${refreshToken}; ${refreshCookieOptions()}`);
  h.append("Set-Cookie", legacyRefreshCookieClear());
  return h;
}
