import { createHmac, randomBytes } from "crypto";
import { getRequiredEnv } from "./env";

const TOKEN_TTL_S = 900;

function b64url(buf: Buffer | string): string {
  const b = typeof buf === "string" ? Buffer.from(buf) : buf;
  return b.toString("base64url");
}

interface JITOptions {
  sub: string;
  tenantId?: string;
  role?: string;
  scope?: string;
  /** Override. Normally derived from the caller's verified session cookie; never from a client header. */
  mfa?: boolean;
  /** Override for the session issued-at (tests / service callers). Normally taken from the verified session cookie. */
  sat?: number;
}

// JIT tier hierarchy (must match api/main.go tier constants):
//   AUTO          → unauthenticated automation (read-only synthetic)
//   OPERATOR      → ADMIN, SECOPS, SOC_LEAD, DEVSECOPS (most state-changing ops)
//   DUAL_CONTROL  → reserved for actions requiring 2-of-N approval
//   CISO          → ADMIN of platform tenant (cross-tenant operator)
//
// This mapping aligns the JIT tier with the session role so the Go API's
// jitMiddleware can enforce tier-gated authorization correctly. Closes G4
// from docs/SECURITY_TENANT_AUDIT.md.
function tierForRole(role: string | undefined): "AUTO" | "OPERATOR" | "DUAL_CONTROL" | "CISO" {
  switch (role) {
    case "ADMIN":
    case "SECOPS":
    case "SOC_LEAD":
    case "DEVSECOPS":
    case "CLOUD_ENGINEER":
      return "OPERATOR";
    case "AUDITOR":
    case "RED_TEAMER":
    case "FINOPS_ANALYST":
    case "CLIENT":
    case "VIEWER":
    case "DESIGNER":
      // Read-only roles → AUTO tier. The Go API's read endpoints accept AUTO;
      // any write endpoint they hit will be rejected at the tier check rather
      // than silently elevated.
      return "AUTO";
    default:
      // Unknown role → safest tier (read-only).
      return "AUTO";
  }
}

function issueHMACToken(secret: string, options: JITOptions, mfa = false, sat = 0): string {
  const now = Math.floor(Date.now() / 1000);
  const tier = tierForRole(options.role);
  const payload = b64url(JSON.stringify({
    sub: options.sub,
    tenant_id: options.tenantId || "tricognita-global",
    role: options.role || "OPERATOR",
    scope: options.scope || "*",
    tier,
    ...(mfa ? { mfa: true } : {}),
    // Issued-at of the session this token speaks for. The Go API refuses it when the user's MFA
    // was reset after that moment, so a reset takes effect on the next call, not at cookie expiry.
    ...(sat > 0 ? { sat } : {}),
    iat: now,
    exp: now + TOKEN_TTL_S
  }));
  const header = b64url('{"alg":"HS256","typ":"JIT"}');
  const body = `${header}.${payload}`;
  const sig = b64url(createHmac("sha256", secret).update(body).digest());
  return `${body}.${sig}`;
}

// MFA state for the token comes only from the caller's signed session cookie, and only when
// that session belongs to the same subject the token is for. Anything else (no request context,
// cron/background callers, a different subject) yields false, which the Go API treats as "not
// MFA-verified" and refuses for MFA-mandated principals (fail closed).
async function sessionFor(sub: string): Promise<{ mfa: boolean; iat: number }> {
  try {
    const { cookies } = await import("next/headers");
    const { verifySession, sessionCookieName } = await import("./auth");
    const jar = await cookies();
    const session = await verifySession(jar.get(sessionCookieName())?.value);
    if (!session || session.email.toLowerCase() !== sub.toLowerCase()) return { mfa: false, iat: 0 };
    return { mfa: session.mfa === true, iat: typeof session.iat === "number" ? session.iat : 0 };
  } catch {
    return { mfa: false, iat: 0 };
  }
}

/**
 * Thrown when a token is asked for a user whose session this request cannot vouch for (no session, a different
 * subject, or the session re-read failed). A user token without its session's issue time (sat) cannot be checked
 * against the account's cut-off, so none is minted: callers answer 503/401 instead (fail closed). The Go API also
 * refuses a real user's token without sat.
 */
export class JitSessionUnavailableError extends Error {
  constructor() {
    super("jit_session_unavailable");
    this.name = "JitSessionUnavailableError";
  }
}

export function isJitSessionUnavailable(err: unknown): err is JitSessionUnavailableError {
  return err instanceof Error && err.name === "JitSessionUnavailableError";
}

/**
 * A service token speaks for a fixed non-user principal (the health probe), never for a person. It carries no sat
 * and Go treats it as a service principal because no users row exists for its subject. Only these subjects qualify.
 */
const SERVICE_SUBJECTS = new Set(["health-probe"]);

export async function getJitToken(optionsOrSub?: string | JITOptions): Promise<string> {
  const options: JITOptions = typeof optionsOrSub === 'string'
    ? { sub: optionsOrSub }
    : (optionsOrSub || { sub: "fallback-" + randomBytes(8).toString("base64url") });

  let secret: string | undefined;
  try {
    secret = getRequiredEnv("SENTINEL_JIT_SECRET");
  } catch {
    secret = undefined;
  }
  if (secret && secret.length >= 32) {
    if (SERVICE_SUBJECTS.has(options.sub)) {
      return issueHMACToken(secret, options, options.mfa ?? false, 0);
    }
    if (options.sat !== undefined && options.sat > 0) {
      return issueHMACToken(secret, options, options.mfa ?? false, options.sat);
    }
    const sess = await sessionFor(options.sub);
    // Errors here propagate: falling through to another credential would hide a failed session check.
    if (!(sess.iat > 0)) throw new JitSessionUnavailableError();
    return issueHMACToken(secret, options, options.mfa ?? sess.mfa, sess.iat);
  }

  try {
    const tok = getRequiredEnv("VERCEL_OIDC_TOKEN");
    return tok;
  } catch (err) {
    if (process.env.NEXT_PHASE === "phase-production-build") {
      return "BUILD_TIME_DUMMY_TOKEN";
    }
    throw new Error("JIT credentials missing (VERCEL_OIDC_TOKEN and SENTINEL_JIT_SECRET)");
  }
}
