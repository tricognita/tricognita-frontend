import { getRequiredEnv } from "./env";
import { REFRESH_TTL_SECONDS, cappedExpiry } from "./session-lifetime";
import { validSat } from "./session-sat";
export { validSat };
// Edge-compatible HMAC session cookies. Signs with SENTINEL_JIT_SECRET.
// Token format: base64url(payload).base64url(hmac)
// payload: { email, role, exp, iat, jti, uat }
// jti — unique token ID, checked against Redis revocation blacklist on every request
// uat — first 16 chars of hex(SHA-256(userAgent)) binds token to client fingerprint
// Refresh tokens: separate 7-day HMAC token, rotating on each use

export type Role = 
  | "ADMIN" 
  | "SECOPS" 
  | "AUDITOR" 
  | "VIEWER"
  | "DEVSECOPS"
  | "SOC_LEAD"
  | "CLOUD_ENGINEER"
  | "RED_TEAMER"
  | "FINOPS_ANALYST"
  | "CLIENT"
  // Design-review account: read-only product surfaces, deny-by-default
  // (lib/dashboard-authz.ts DESIGNER_ROUTES, lib/api-authz.ts DESIGNER_API).
  | "DESIGNER";

export const ROLES: Role[] = [
  "ADMIN", "SECOPS", "AUDITOR", "VIEWER",
  "DEVSECOPS", "SOC_LEAD", "CLOUD_ENGINEER",
  "RED_TEAMER", "FINOPS_ANALYST", "CLIENT", "DESIGNER"
];

const COOKIE_NAME    = "trico_session";
const REFRESH_COOKIE = "trico_refresh";
const SESSION_TTL_SECONDS = 15 * 60;         // 15 min access token
// Refresh tokens live 7 days per rotation, but never past ABSOLUTE_SESSION_SECONDS (30 days) from the original
// authentication: see lib/session-lifetime.ts.

function base64url(bytes: Uint8Array): string {
  let str = "";
  for (const b of bytes) str += String.fromCharCode(b);
  return btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64urlDecode(s: string): Uint8Array {
  const padded = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function enc(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

function dec(b: Uint8Array): string {
  return new TextDecoder().decode(b);
}

function toBuffer(u: Uint8Array): ArrayBuffer {
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
}

async function hmac(secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    toBuffer(enc(secret)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, toBuffer(enc(data)));
  return new Uint8Array(sig);
}

function getSecret(): string {
  try {
    const s = getRequiredEnv("SENTINEL_JIT_SECRET");
    if (s.length < 32) throw new Error("SENTINEL_JIT_SECRET must be >= 32 bytes");
    return s;
  } catch (err) {
    // If not in build phase and secret is truly missing, this will fail.
    // getRequiredEnv already handles build-phase skipping.
    return "";
  }
}

export interface Session {
  email: string;
  role: Role;
  tenantId: string;
  exp: number;
  iat: number;   // issued-at (unix seconds)
  jti: string;   // unique token ID; also the Go-side revocation handle (jti:rev:<jti>)
  /**
   * Session authentication time (unix seconds): when this session lineage signed in, never later than the
   * account's Go cut-off at that moment (sat = max(now, sessions_valid_after)). Copied UNCHANGED through every
   * refresh and into every JIT token (claim `sat`), so Go can void the whole lineage after a password write,
   * MFA reset, role change or deactivation. See docs/02_Company/Backend/AUTH_CONTRACT_BFF_GO.md §2.
   */
  sat: number;
  uat: string;   // first 16 hex chars of SHA-256(userAgent) — client binding
  mustReset?: boolean;
  /** true only when a second factor was verified at login; copied into the signed JIT `mfa` claim. */
  mfa?: boolean;
  /**
   * The password was right but a new authenticator must be enrolled before any ordinary access
   * (after an MFA reset). middleware.ts confines such a session to enrolment; see lib/mfa-enrol.ts.
   */
  mfaEnrol?: boolean;
}

// Generate a 128-bit random token ID (jti)
function randomJti(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map(b => b.toString(16).padStart(2, "0")).join("");
}

// Truncated SHA-256 of userAgent — not stored in logs, only in token for binding
async function uaFingerprint(userAgent: string): Promise<string> {
  if (!userAgent) return "none";
  const digest = await crypto.subtle.digest("SHA-256", toBuffer(enc(userAgent)));
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 16); // 64-bit fingerprint prefix
}

// signSession: email + role + tenantId + UA fingerprint → signed token
// sat: the lineage's authentication time. Omit it at sign-in (it becomes this token's iat); a refresh or a
// re-issue passes the existing session's sat so the lineage keeps its original authentication time.
export async function signSession(email: string, role: Role, tenantId: string, userAgent = "", mustReset = false, mfa = false, mfaEnrol = false, notBefore = 0, maxExp = Infinity, sat?: number): Promise<string> {
  const secret = getSecret();
  const now = Math.floor(Date.now() / 1000);
  const iat = Math.max(now, notBefore);
  const payload: Session = {
    email,
    role,
    tenantId,
    // maxExp: the session's absolute deadline when this token is issued by a refresh (S3), so an access token
    // never outlives the 30-day cap by its own 15 minutes.
    exp: Math.min(now + SESSION_TTL_SECONDS, maxExp),
    // Never earlier than the user's last MFA reset (rounded up to a whole second by Go): a sign-in in
    // the very second after a reset is born valid instead of being voided by it.
    iat,
    jti: randomJti(),
    sat: sat ?? iat,
    uat: await uaFingerprint(userAgent),
    mustReset,
    ...(mfa ? { mfa: true } : {}),
    ...(mfaEnrol ? { mfaEnrol: true } : {}),
  };
  const payloadB64 = base64url(enc(JSON.stringify(payload)));
  const sig = await hmac(secret, payloadB64);
  return `${payloadB64}.${base64url(sig)}`;
}

// verifySession: validates HMAC, expiry, UA fingerprint, and JTI revocation.
// Pass currentUA to enforce per-client binding; omit/empty to skip UA check.
export async function verifySession(
  token: string | undefined,
  currentUA = "",
  checkRevocation = true,  // set false only in refresh flow to avoid double Redis call
  requireSat = true,       // false ONLY for sign-out, so a cookie issued before sat existed can still be revoked
): Promise<Session | null> {
  return (await verifySessionOutcome(token, currentUA, checkRevocation, requireSat)).session;
}

/**
 * Same checks as verifySession, but says WHY there is no session. The security outcome is identical (no session);
 * the difference is for the caller that can tell a signed-out user (401) from a revocation store that could not
 * be asked under REVOCATION_FAIL_CLOSED (503): the Edge middleware answers the second with 503 + Retry-After
 * instead of making an outage look like a sign-out.
 */
export type SessionOutcome =
  | { session: Session; reason?: undefined }
  | { session: null; reason: "invalid" | "revoked" | "revocation_unavailable" };

export async function verifySessionOutcome(
  token: string | undefined,
  currentUA = "",
  checkRevocation = true,
  requireSat = true,
): Promise<SessionOutcome> {
  const invalid: SessionOutcome = { session: null, reason: "invalid" };
  if (!token) return invalid;
  const parts = token.split(".");
  if (parts.length !== 2) return invalid;
  try {
    const secret = getSecret();
    const expected = await hmac(secret, parts[0]);
    const given = base64urlDecode(parts[1]);
    if (expected.length !== given.length) return invalid;
    let diff = 0;
    for (let i = 0; i < expected.length; i++) diff |= expected[i] ^ given[i];
    if (diff !== 0) return invalid;
    const payload = JSON.parse(dec(base64urlDecode(parts[0]))) as Partial<Session>;
    if (!payload.email || !payload.role || !payload.tenantId || !payload.exp || !payload.jti) return invalid;
    if (!ROLES.includes(payload.role as Role)) return invalid;
    if (payload.exp < Math.floor(Date.now() / 1000)) return invalid;
    // The Go token contract needs the lineage's authentication time. A cookie without a sane one (issued before
    // sat existed, or malformed) is not a session: the client refreshes, and the refresh carries sat forward.
    if (payload.sat !== undefined ? !validSat(payload.sat, payload.iat) : requireSat) return invalid;
    // JTI revocation: check Redis blacklist — invalidates stolen cookies immediately
    if (checkRevocation) {
      const { checkJtiRevocation, sessionLineageId } = await import("@/lib/token-store");
      const lineage = payload.sat === undefined ? undefined : await sessionLineageId(payload.tenantId, payload.email, payload.sat);
      const state = await checkJtiRevocation(payload.jti, lineage);
      if (state === "revoked") return { session: null, reason: "revoked" };
      if (state === "unavailable") return { session: null, reason: "revocation_unavailable" };
    }
    // UA binding: if token has a uat and caller provides a UA, they must match.
    // uat="none" means the token was issued without a UA (allows all clients).
    if (currentUA && payload.uat && payload.uat !== "none") {
      const fingerprint = await uaFingerprint(currentUA);
      if (fingerprint !== payload.uat) return invalid;
    }
    return { session: payload as Session };
  } catch {
    return invalid;
  }
}

export function sessionCookieName(): string {
  return COOKIE_NAME;
}

export function refreshCookieName(): string {
  return REFRESH_COOKIE;
}

export function sessionCookieOptions(): string {
  const isProd = process.env.NODE_ENV === "production";
  return [
    `HttpOnly`,
    `Path=/`,
    `SameSite=Lax`,
    isProd ? "Secure" : "",
    `Max-Age=${SESSION_TTL_SECONDS}`,
  ].filter(Boolean).join("; ");
}

/**
 * The refresh cookie is scoped to /api/auth, not just /api/auth/refresh: sign-out, a password change and a
 * completed enrolment must be able to see it to delete the token from the store (a cookie scoped to the
 * refresh route never reached them, so the token survived sign-out). HttpOnly + SameSite=Strict still apply.
 * Earlier builds set Path=/api/auth/refresh; LEGACY_REFRESH_COOKIE_PATH is cleared alongside for them.
 */
export const REFRESH_COOKIE_PATH = "/api/auth";
export const LEGACY_REFRESH_COOKIE_PATH = "/api/auth/refresh";

export function refreshCookieOptions(): string {
  const isProd = process.env.NODE_ENV === "production";
  return [
    `HttpOnly`,
    `Path=${REFRESH_COOKIE_PATH}`,
    `SameSite=Strict`,         // Strict for refresh (not Lax) — harder to CSRF
    isProd ? "Secure" : "",
    `Max-Age=${REFRESH_TTL_SECONDS}`,
  ].filter(Boolean).join("; ");
}

// ─── Refresh Token ────────────────────────────────────────────────────────────

export interface RefreshPayload {
  email: string;
  role:  Role;
  tenantId: string;
  jti:   string; // refresh token's own jti
  iat:   number;
  exp:   number;
  mfa?:  boolean; // second factor verified at login; survives refresh
  /**
   * Original authentication time (Unix seconds). Set at sign-in, copied unchanged on every rotation, so
   * rotation can never extend the session past at + ABSOLUTE_SESSION_SECONDS (lib/session-lifetime.ts).
   * Optional only in the type: tokens issued before this policy lack it and are refused at refresh.
   */
  at?:   number;
  /**
   * The lineage's session authentication time for the Go contract (see Session.sat). Set at sign-in, copied
   * unchanged on every rotation. Tokens issued before it existed are read with sat = at (verifyRefreshToken).
   */
  sat?:  number;
}

/**
 * authTime: the ORIGINAL authentication time. Omit it at sign-in (it becomes now); a rotation passes the old
 * token's `at`. An authTime that has already used up the absolute lifetime cannot be signed: callers check
 * checkAbsoluteLifetime first, this is the second lock.
 * sat: omit at sign-in (it becomes this token's iat, i.e. max(now, notBefore)); a rotation passes the old sat.
 */
export async function signRefreshToken(email: string, role: Role, tenantId: string, mfa = false, notBefore = 0, authTime?: number, sat?: number): Promise<string> {
  const secret = getSecret();
  const real = Math.floor(Date.now() / 1000);
  const now = Math.max(real, notBefore);
  const at = authTime ?? real;
  const exp = cappedExpiry(now, at, REFRESH_TTL_SECONDS);
  if (exp <= now) throw new Error("session_lifetime_exceeded");
  const payload: RefreshPayload = {
    email, role, tenantId,
    jti: randomJti(),
    iat: now,
    exp,
    at,
    sat: sat ?? now,
    ...(mfa ? { mfa: true } : {}),
  };
  const payloadB64 = base64url(enc(JSON.stringify(payload)));
  const sig = await hmac(secret + ":refresh", payloadB64); // different key domain from access tokens
  return `${payloadB64}.${base64url(sig)}`;
}

export async function verifyRefreshToken(token: string | undefined): Promise<RefreshPayload | null> {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  try {
    const secret = getSecret();
    const expected = await hmac(secret + ":refresh", parts[0]);
    const given = base64urlDecode(parts[1]);
    if (expected.length !== given.length) return null;
    let diff = 0;
    for (let i = 0; i < expected.length; i++) diff |= expected[i] ^ given[i];
    if (diff !== 0) return null;
    const payload = JSON.parse(dec(base64urlDecode(parts[0]))) as Partial<RefreshPayload>;
    if (!payload.email || !payload.role || !payload.tenantId || !payload.exp || !payload.jti) return null;
    if (!ROLES.includes(payload.role as Role)) return null;
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    // Present but unusable (malformed, milliseconds, in the future): not a refresh token.
    if (payload.sat !== undefined && !validSat(payload.sat, payload.iat)) return null;
    // Tokens issued before `sat` existed: the original authentication time `at` is the lineage's sat. Not validated
    // here: a missing or future `at` is refused by the absolute-lifetime rule with its own reason, and a lineage whose
    // `at` precedes the account's cut-off is refused by decideRefresh.
    if (payload.sat === undefined && typeof payload.at === "number") payload.sat = payload.at;
    return payload as RefreshPayload;
  } catch {
    return null;
  }
}

// ── Zero-Trust Route → Role Map ─────────────────────────────────────────────
// Lives in lib/dashboard-authz.ts (dependency-free, so it is unit-testable);
// re-exported here so middleware.ts keeps one import.
export { isRoleAllowed } from "./dashboard-authz";
