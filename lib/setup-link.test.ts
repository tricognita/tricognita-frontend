// First-admin activation (BFF): the platform-admin mint+email route, the public redeem route, the invitation
// template, and the public-path / CSRF classification. Handlers run for real; session, Go calls, email, audit and
// rate limiter are replaced. Synthetic data.
import { test, mock } from "node:test";
import assert from "node:assert/strict";

type Session = { email: string; role: string; tenantId: string; mfa?: boolean; jti: string; exp: number } | null;
const st = {
  session: null as Session,
  mint: (async () => ({ kind: "ok", token: "TOKEN-abcdefghijklmnopqrstuvwxyz0123456789", expiresAt: "2026-12-13T00:00:00Z", email: "first@cust.test", name: "First Admin", userId: "u1" })) as (t: unknown) => Promise<unknown>,
  minted: [] as unknown[],
  complete: (async () => "ok") as (t: string, p: string) => Promise<string>,
  completed: [] as Array<[string, string]>,
  sent: [] as Array<{ to: string[]; text: string }>,
  sendResult: { ok: true } as { ok: true } | { ok: false; reason: "send_failed" | "not_configured" },
  audits: [] as Array<{ action: string; detail: Record<string, unknown> }>,
  allowed: true,
  failures: 0,
};
mock.module("next/headers", { namedExports: { cookies: async () => ({ get: () => ({ value: "sess" }) }) } });
mock.module("@/lib/auth", { namedExports: { verifySession: async () => st.session, sessionCookieName: () => "session" } });
mock.module("@/lib/users-go", {
  namedExports: {
    mintSetupToken: async (t: unknown) => { st.minted.push(t); return st.mint(t); },
    completeSetupPassword: async (t: string, p: string) => { st.completed.push([t, p]); return st.complete(t, p); },
    isIdentityUnavailable: (e: unknown) => e instanceof Error && e.name === "IdentityUnavailableError",
  },
});
mock.module("@/lib/notify", { namedExports: { sendPlainEmail: async (o: { to: string[]; text: string }) => { st.sent.push(o); return st.sendResult; } } });
mock.module("@/lib/server-audit", { namedExports: { recordServerAuditEvent: async (_s: unknown, action: string, detail: Record<string, unknown>) => { st.audits.push({ action, detail }); return true; } } });
mock.module("@/lib/rate-limit", {
  namedExports: {
    checkLimit: async () => (st.allowed ? { allowed: true, retryAfterSeconds: 0 } : { allowed: false, retryAfterSeconds: 30 }),
    recordFailure: async () => { st.failures++; },
  },
});

import { PLATFORM_TENANT as PLATFORM } from "./platform-tenant";
const platformAdmin = (): NonNullable<Session> => ({ email: "op@platform.test", role: "ADMIN", tenantId: PLATFORM, mfa: true, jti: "j", exp: Math.floor(Date.now() / 1000) + 600 });
const reset = () => {
  st.session = platformAdmin(); st.minted = []; st.completed = []; st.sent = []; st.audits = []; st.allowed = true; st.failures = 0;
  st.sendResult = { ok: true };
  st.mint = async () => ({ kind: "ok", token: "TOKEN-abcdefghijklmnopqrstuvwxyz0123456789", expiresAt: "2026-12-13T00:00:00Z", email: "first@cust.test", name: "First Admin", userId: "u1" });
  st.complete = async () => "ok";
  process.env.APP_BASE_URL = "https://app.example.test";
};
const link = async (body: unknown) => (await import("../app/api/admin/platform/setup-link/route")).POST(new Request("http://localhost/api/admin/platform/setup-link", { method: "POST", body: JSON.stringify(body) }));
const setup = async (body: unknown) => (await import("../app/api/auth/setup-password/route")).POST(new Request("http://localhost/api/auth/setup-password", { method: "POST", body: JSON.stringify(body) }));
const GOOD_PW = "correct-horse-battery-1";

test("setup-link: only an MFA-verified platform ADMIN may mint; nothing is minted otherwise", async () => {
  reset(); st.session = null;
  assert.equal((await link({ userId: "u1" })).status, 401);
  for (const s of [{ ...platformAdmin(), role: "SECOPS" }, { ...platformAdmin(), tenantId: "customer-a" }, { ...platformAdmin(), mfa: false }]) {
    st.session = s;
    assert.equal((await link({ userId: "u1" })).status, 403, JSON.stringify(s));
  }
  assert.equal(st.minted.length, 0);
  assert.equal(st.sent.length, 0);
});

test("setup-link: validation, then success emails the link and does not echo the token back", async () => {
  reset();
  assert.equal((await link({})).status, 400);
  assert.equal((await link({ email: "nope" })).status, 400);
  const r = await link({ userId: "u1" });
  assert.equal(r.status, 200);
  const out = await r.json();
  assert.equal(out.delivery.status, "sent");
  assert.equal(out.setupLink, undefined);
  assert.ok(!JSON.stringify(out).includes("TOKEN-"));
  assert.equal(st.sent.length, 1);
  assert.deepEqual(st.sent[0].to, ["first@cust.test"]);
  assert.ok(st.sent[0].text.includes("https://app.example.test/setup-password?token=TOKEN-abcdefghijklmnopqrstuvwxyz0123456789"));
  assert.ok(st.sent[0].text.includes("72 hours"));
  assert.equal(st.audits[0].action, "user.setup_link_sent");
  assert.ok(!JSON.stringify(st.audits).includes("TOKEN-"));
});

test("setup-link: a failed or unconfigured send returns the link once so it can be handed over; refusals map to status codes", async () => {
  reset(); st.sendResult = { ok: false, reason: "send_failed" };
  let out = await (await link({ email: "First@Cust.test" })).json();
  assert.deepEqual(st.minted[0], { email: "first@cust.test" });
  assert.equal(out.delivery.status, "failed");
  assert.ok(String(out.setupLink).startsWith("https://app.example.test/setup-password?token="));
  delete process.env.APP_BASE_URL;
  out = await (await link({ userId: "u1" })).json();
  assert.equal(out.delivery.status, "not_configured");
  assert.equal(out.setupLink, undefined);
  reset(); st.mint = async () => ({ kind: "not_awaiting_setup" });
  assert.equal((await link({ userId: "u1" })).status, 409);
  st.mint = async () => ({ kind: "not_found" });
  assert.equal((await link({ userId: "u1" })).status, 404);
  assert.equal(st.sent.length, 0);
});

test("setup-password: weak password and missing token are 400 without calling Go; bad token is one generic error and counts a failure", async () => {
  reset();
  assert.equal((await setup({ token: "t".repeat(43), password: "short" })).status, 400);
  assert.equal((await setup({ password: GOOD_PW })).status, 400);
  assert.equal(st.completed.length, 0);
  st.complete = async () => "invalid_token";
  const r = await setup({ token: "t".repeat(43), password: GOOD_PW });
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error, "invalid_or_expired_link");
  assert.equal(st.failures, 1);
});

test("setup-password: success passes the token and password to Go; rate-limited callers never reach Go", async () => {
  reset();
  const ok = await setup({ token: "t".repeat(43), password: GOOD_PW });
  assert.equal(ok.status, 200);
  assert.deepEqual(st.completed[0], ["t".repeat(43), GOOD_PW]);
  st.completed = []; st.allowed = false;
  assert.equal((await setup({ token: "t".repeat(43), password: GOOD_PW })).status, 429);
  assert.equal(st.completed.length, 0);
});

test("classification: the redeem route is public (no session), the mint route is ADMIN and platform-only, and CSRF still applies to both", async () => {
  const { apiRequiredRoles, isPlatformOnlyApi } = await import("./api-authz");
  const { buildAllowedOrigins, isOriginAllowed } = await import("./csrf-origins");
  assert.equal(apiRequiredRoles("/api/auth/setup-password", "POST"), "public");
  assert.deepEqual(apiRequiredRoles("/api/admin/platform/setup-link", "POST"), ["ADMIN"]);
  assert.equal(isPlatformOnlyApi("/api/admin/platform/setup-link"), true);
  const allowed = buildAllowedOrigins({} as never);
  // middleware.ts runs originAllowed for every non-GET /api request before the public check.
  assert.equal(isOriginAllowed("https://evil.example", allowed), false);
  assert.equal(isOriginAllowed(null, allowed), false);
});
