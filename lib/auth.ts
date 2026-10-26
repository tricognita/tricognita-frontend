import { getRequiredEnv } from "./env";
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
const REFRESH_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days refresh token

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
  jti: string;   // unique token ID for replay prevention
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
export async function signSession(email: string, role: Role, tenantId: string, userAgent = "", mustReset = false, mfa = false, mfaEnrol = false, notBefore = 0): Promise<string> {
  const secret = getSecret();
  const now = Math.floor(Date.now() / 1000);
  const payload: Session = {
    email,
    role,
    tenantId,
    exp: now + SESSION_TTL_SECONDS,
    // Never earlier than the user's last MFA reset (rounded up to a whole second by Go): a sign-in in
    // the very second after a reset is born valid instead of being voided by it.
    iat: Math.max(now, notBefore),
    jti: randomJti(),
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
  checkRevocation = true  // set false only in refresh flow to avoid double Redis call
): Promise<Session | null> {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  try {
    const secret = getSecret();
    const expected = await hmac(secret, parts[0]);
    const given = base64urlDecode(parts[1]);
    if (expected.length !== given.length) return null;
    let diff = 0;
    for (let i = 0; i < expected.length; i++) diff |= expected[i] ^ given[i];
    if (diff !== 0) return null;
    const payload = JSON.parse(dec(base64urlDecode(parts[0]))) as Partial<Session>;
    if (!payload.email || !payload.role || !payload.tenantId || !payload.exp || !payload.jti) return null;
    if (!ROLES.includes(payload.role as Role)) return null;
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    // JTI revocation: check Redis blacklist — invalidates stolen cookies immediately
    if (checkRevocation) {
      const { isJtiRevoked } = await import("@/lib/token-store");
      if (await isJtiRevoked(payload.jti)) return null;
    }
    // UA binding: if token has a uat and caller provides a UA, they must match.
    // uat="none" means the token was issued without a UA (allows all clients).
    if (currentUA && payload.uat && payload.uat !== "none") {
      const fingerprint = await uaFingerprint(currentUA);
      if (fingerprint !== payload.uat) return null;
    }
    return payload as Session;
  } catch {
    return null;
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
}

export async function signRefreshToken(email: string, role: Role, tenantId: string, mfa = false, notBefore = 0): Promise<string> {
  const secret = getSecret();
  const now = Math.max(Math.floor(Date.now() / 1000), notBefore);
  const payload: RefreshPayload = {
    email, role, tenantId,
    jti: randomJti(),
    iat: now,
    exp: now + REFRESH_TTL_SECONDS,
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
    return payload as RefreshPayload;
  } catch {
    return null;
  }
}

// ── Zero-Trust Route → Role Map ─────────────────────────────────────────────
// Lives in lib/dashboard-authz.ts (dependency-free, so it is unit-testable);
// re-exported here so middleware.ts keeps one import.
export { isRoleAllowed } from "./dashboard-authz";
