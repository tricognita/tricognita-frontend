import { createHmac, randomBytes } from "node:crypto";

const b64 = (x: Buffer | string) => (typeof x === "string" ? Buffer.from(x) : x).toString("base64url");

/** Mint a short-lived Go-API token the way the BFF does (HS256 over the local stack's throwaway signing value).
 *  Like the BFF it carries sat (default: a session that started now; pass sat: 0 to mint one without it) and a
 *  session jti (default: a fresh random one, the shape lib/auth.ts randomJti issues; pass jti: "" to omit it).
 *  Only for direct-to-Go checks against the DISPOSABLE stack. */
export function mintJit(o: { sub: string; tenant: string; role: string; tier?: string; scope?: string; mfa?: boolean; ttlSeconds?: number; signingValue?: string; sat?: number; jti?: string }): string {
  const signing = o.signingValue ?? process.env.SENTINEL_JIT_SECRET;
  if (!signing) throw new Error("local stack signing value not in the environment (run through run.sh)");
  const now = Math.floor(Date.now() / 1000);
  const tier = o.tier ?? (["ADMIN", "SECOPS"].includes(o.role) ? "OPERATOR" : "AUTO");
  const payload = b64(JSON.stringify({ sub: o.sub, tenant_id: o.tenant, role: o.role, scope: o.scope ?? "*", tier, ...(o.mfa ? { mfa: true } : {}), ...(o.sat === 0 ? {} : { sat: o.sat ?? now }), ...(o.jti === "" ? {} : { jti: o.jti ?? randomBytes(16).toString("hex") }), iat: now, exp: now + (o.ttlSeconds ?? 300) }));
  const head = b64('{"alg":"HS256","typ":"JIT"}');
  const sig = b64(createHmac("sha256", signing).update(`${head}.${payload}`).digest());
  return `${head}.${payload}.${sig}`;
}
