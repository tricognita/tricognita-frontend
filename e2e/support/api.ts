import { request, type APIRequestContext } from "@playwright/test";
import { BASE } from "./env";
import { mfaSecretFor } from "./personas";
import { totp } from "./totp";

export type Json = Record<string, any>;

/** A cookie-jar backed client for the BFF (the same endpoints the browser calls). */
export async function newClient(): Promise<APIRequestContext> {
  return request.newContext({ baseURL: BASE, extraHTTPHeaders: { Origin: BASE } });
}

export async function post(c: APIRequestContext, path: string, data: Json) {
  const r = await c.post(path, { data });
  return { status: r.status(), body: (await r.json().catch(() => ({}))) as Json };
}
export async function get(c: APIRequestContext, path: string) {
  const r = await c.get(path);
  return { status: r.status(), body: (await r.json().catch(() => ({}))) as Json };
}

export async function login(c: APIRequestContext, email: string, password: string, mfaSecret?: string) {
  const secret = mfaSecret ?? mfaSecretFor(email);
  let r = await post(c, "/api/auth/login", { email, password });
  if (r.body.mfa_required && secret) {
    r = await post(c, "/api/auth/login", { email, password, mfaCode: await totp(secret) });
  }
  return r;
}

/** Enrol TOTP for the signed-in user through the real endpoints; returns the base32 secret. */
export async function enrolMfa(c: APIRequestContext): Promise<string> {
  const g = await get(c, "/api/auth/mfa");
  if (g.status !== 200 || !g.body.secret) throw new Error(`mfa begin failed: ${g.status}`);
  const code = await totp(g.body.secret);
  const p = await post(c, "/api/auth/mfa", { action: "enable", code });
  if (p.status !== 200) throw new Error(`mfa confirm failed: ${p.status} ${JSON.stringify(p.body)}`);
  return g.body.secret;
}

/** Create a user in the signed-in admin's tenant and finish its forced password change; returns credentials. */
export async function createSettledUser(admin: APIRequestContext, o: { email: string; name: string; role: string; password: string }) {
  const inv = await post(admin, "/api/auth/users", { email: o.email, name: o.name, role: o.role });
  if (inv.status !== 201) throw new Error(`invite ${o.email}: ${inv.status} ${JSON.stringify(inv.body)}`);
  const id = inv.body.user.id as string;
  const tmp = `Tmp!${Math.random().toString(36).slice(2)}Zz9aa`;
  const rs = await post(admin, "/api/auth/admin-reset-password", { userId: id, tempPassword: tmp });
  if (rs.status !== 200) throw new Error(`temp password: ${rs.status}`);
  const c = await newClient();
  const l = await login(c, o.email, tmp);
  if (l.status !== 200) throw new Error(`first login: ${l.status}`);
  const f = await post(c, "/api/auth/reset-password", { password: o.password });
  if (f.status !== 200) throw new Error(`forced change: ${f.status}`);
  // A completed password write voids every earlier session of the account (this one included), so sign in again.
  const again = await login(c, o.email, o.password);
  if (again.status !== 200) throw new Error(`sign-in after the forced change: ${again.status}`);
  return { id, client: c };
}

/** The raw value of a cookie in a client's jar (for replaying an old refresh token). */
export async function cookieValue(c: APIRequestContext, name: string): Promise<string> {
  const st = await c.storageState();
  const v = st.cookies.find((x) => x.name === name)?.value;
  if (!v) throw new Error(`no ${name} cookie`);
  return v;
}

/** POST /api/auth/refresh presenting a specific refresh token value. */
export async function refreshWith(c: APIRequestContext, token: string) {
  const r = await c.post("/api/auth/refresh", { headers: { Cookie: `trico_refresh=${token}` }, data: {} });
  return { status: r.status(), body: (await r.json().catch(() => ({}))) as Json };
}
