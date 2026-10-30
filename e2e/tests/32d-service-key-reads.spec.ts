import { test, expect, type APIRequestContext } from "@playwright/test";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { NEW_PW, TENANT_A, TENANT_B } from "../support/env";
import { newClient, login, post, get, enrolMfa, createSettledUser, cookieValue } from "../support/api";

// LOCAL. Reads that Go's `sat` check cannot protect: BFF routes that talk to Go with the service key (identity) or
// read BFF-local stores (Redis) never present a per-request JIT, so only the edge's liveness verdict stands between a
// voided session and their data. The edge caches that verdict for 2 s (lib/session-live.ts), so each case primes the
// cache with the old session, demotes the account / resets its MFA, and IMMEDIATELY (asserted < 2 s) reads with the old
// cookie. A read must be refused (401) or provably limited to the caller's own record.

const stamp = Date.now();
const WINDOW_MS = 2_000;

/** Reads a non-admin session can reach that return more than the caller's own record, or change state. */
const WIDE_READS = ["/api/auth/mfa", "/api/notifications", "/api/usage", "/api/feedback"];
/** Self-reads: each may answer from the cache, but only about the caller. */
const SELF_READS = ["/api/auth/me", "/api/auth/account"];

async function setup(tag: string, role: "SECOPS" | "ADMIN") {
  const admin = await newClient();
  await login(admin, PERSONAS.adminA.email, PERSONA_PW);
  const email = `skr.${tag}.${stamp}@acme.e2e.test`;
  const u = await createSettledUser(admin, { name: `SKR ${tag}`, email, role, password: NEW_PW });
  const secret = await enrolMfa(u.client);
  const old = await newClient();
  const signed = await login(old, email, NEW_PW, secret);
  expect(signed.status, JSON.stringify(signed.body)).toBe(200);
  return { admin, old, email, id: u.id };
}

async function readAll(c: APIRequestContext, paths: string[]) {
  const out: Record<string, { status: number; body: Record<string, any> }> = {};
  for (const p of paths) out[p] = await get(c, p);
  return out;
}

for (const kind of ["demotion", "mfa-reset"] as const) {
  test(`${kind}: the old cookie cannot read tenant-wide data or start an enrolment inside the edge cache window`, async () => {
    const s = await setup(kind, "SECOPS");
    // Positive control + prime: the edge now holds a "live" profile for this session.
    const ok = await readAll(s.old, [...WIDE_READS.filter((p) => p !== "/api/auth/mfa"), ...SELF_READS]);
    for (const [p, r] of Object.entries(ok)) expect(r.status, `valid session ${p}`).toBe(200);
    const primed = Date.now();
    if (kind === "demotion") {
      const r = await s.admin.patch(`/api/auth/users/${s.id}`, { data: { role: "VIEWER" } });
      expect(r.status(), await r.text()).toBe(200);
    } else {
      expect((await post(s.admin, "/api/auth/admin-reset-mfa", { userId: s.id, confirm: s.email })).status).toBe(200);
    }
    const firstAttemptAt = Date.now() - primed;
    const wide = await readAll(s.old, WIDE_READS);
    const self = await readAll(s.old, SELF_READS);
    test.info().annotations.push({ type: "window", description: `first attempt ${firstAttemptAt} ms after priming; ${JSON.stringify(Object.fromEntries(Object.entries(wide).map(([k, v]) => [k, v.status])))}` });
    expect(firstAttemptAt, "precondition: the first attempt started inside the 2 s cache window").toBeLessThan(WINDOW_MS);

    for (const [p, r] of Object.entries(wide)) {
      expect(r.status, `${p} with the old cookie -> ${r.status}`).toBe(401);
      expect(r.body.secret, `${p} must not hand a TOTP secret to a voided session`).toBeUndefined();
    }
    // Self reads: refused, or only about the caller's own account and tenant.
    for (const [p, r] of Object.entries(self)) {
      if (r.status === 401) continue;
      expect(r.status, `${p} -> ${r.status}`).toBe(200);
      const email = (r.body.email ?? r.body.user?.email) as string | undefined;
      expect(email?.toLowerCase(), `${p} describes only the caller`).toBe(s.email.toLowerCase());
      const tenant = r.body.user?.tenantId ?? r.body.tenantId;
      if (tenant !== undefined) expect(tenant).toBe(TENANT_A.slug);
    }
  });
}

test("a stale cookie cannot replace a user's pending authenticator (GET /api/auth/mfa has a side effect)", async () => {
  const s = await setup("pending", "SECOPS");
  expect((await get(s.old, "/api/usage")).status).toBe(200);
  const primed = Date.now();
  expect((await post(s.admin, "/api/auth/admin-reset-mfa", { userId: s.id, confirm: s.email })).status).toBe(200);
  const r = await get(s.old, "/api/auth/mfa");
  expect(Date.now() - primed, "precondition: inside the window").toBeLessThan(WINDOW_MS);
  expect(r.status).toBe(401);
  expect(r.body.secret).toBeUndefined();
});

test("a demoted ADMIN's old cookie gets the tenant feed only, never more than before", async () => {
  const s = await setup("notif", "ADMIN");
  expect((await get(s.old, "/api/notifications")).status).toBe(200);
  const primed = Date.now();
  const d = await s.admin.patch(`/api/auth/users/${s.id}`, { data: { role: "VIEWER" } });
  expect(d.status()).toBe(200);
  const r = await get(s.old, "/api/notifications");
  expect(Date.now() - primed, "precondition: inside the window").toBeLessThan(WINDOW_MS);
  expect(r.status).toBe(401);
});

test("an unrelated change to another user does not end a valid session on these routes", async () => {
  const s = await setup("unrelated", "SECOPS");
  expect((await get(s.old, "/api/usage")).status).toBe(200);
  const other = await createSettledUser(s.admin, { name: "Other", email: `skr.other.${stamp}@acme.e2e.test`, role: "VIEWER", password: NEW_PW });
  expect((await s.admin.patch(`/api/auth/users/${other.id}`, { data: { role: "AUDITOR" } })).status()).toBe(200);
  for (const p of ["/api/usage", "/api/notifications", "/api/feedback"]) {
    expect((await get(s.old, p)).status, p).toBe(200);
  }
});

test("positive controls: a normal viewer session reads its own tenant's data", async () => {
  const c = await newClient();
  expect((await login(c, PERSONAS.viewerA.email, PERSONA_PW)).status).toBe(200);
  for (const p of ["/api/usage", "/api/notifications", "/api/feedback", "/api/auth/me", "/api/auth/account"]) {
    expect((await get(c, p)).status, p).toBe(200);
  }
  const me = await get(c, "/api/auth/me");
  expect(me.body.email).toBe(PERSONAS.viewerA.email);
});

test("tenant comes from the verified session, not from the query: a foreign tenant id changes nothing", async () => {
  const c = await newClient();
  expect((await login(c, PERSONAS.viewerA.email, PERSONA_PW)).status).toBe(200);
  const plain = await get(c, "/api/usage");
  const foreign = await get(c, `/api/usage?tenantId=${TENANT_B.slug}&tenant=${TENANT_B.slug}`);
  expect(foreign.status).toBe(200);
  expect(foreign.body.period).toBe(plain.body.period);
  expect(foreign.body.active_users).toBe(plain.body.active_users);
  const fb = await get(c, `/api/feedback?tenantId=${TENANT_B.slug}`);
  expect(fb.status).toBe(200);
  for (const e of (fb.body.entries ?? fb.body.feedback ?? []) as Array<{ tenantId?: string; tenant_id?: string }>) {
    expect(e.tenantId ?? e.tenant_id ?? TENANT_A.slug).toBe(TENANT_A.slug);
  }
});

test("a customer ADMIN's notification feed holds only its own tenant's events (not the cross-tenant admin key)", async () => {
  const b = await newClient();
  expect((await login(b, PERSONAS.adminB.email, PERSONA_PW)).status).toBe(200);
  const marker = `skr.globex.${stamp}@globex.e2e.test`;
  // Writes an event (invitation, untenanted -> the cross-tenant key) that names a Globex address.
  await post(b, "/api/auth/users", { email: marker, name: "SKR Globex", role: "VIEWER" });
  const a = await newClient();
  expect((await login(a, PERSONAS.adminA.email, PERSONA_PW)).status).toBe(200);
  const r = await get(a, "/api/notifications");
  expect(r.status).toBe(200);
  const list = (r.body.notifications ?? []) as Array<{ tenant_id?: string | null; body?: string; title?: string }>;
  test.info().annotations.push({ type: "feed", description: `${list.length} notifications seen by Acme admin` });
  for (const n of list) {
    expect(n.tenant_id, "every event an Acme admin sees belongs to Acme").toBe(TENANT_A.slug);
    expect(JSON.stringify(n)).not.toContain(marker);
  }
});

test("a revoked (signed-out) cookie is refused on every one of these routes", async () => {
  const c = await newClient();
  expect((await login(c, PERSONAS.viewerA.email, PERSONA_PW)).status).toBe(200);
  const token = await cookieValue(c, "trico_session");
  expect((await get(c, "/api/usage")).status).toBe(200);
  expect((await post(c, "/api/auth/logout", {})).status).toBeLessThan(400);
  const replay = await newClient();
  for (const p of [...WIDE_READS, ...SELF_READS]) {
    const r = await replay.get(p, { headers: { Cookie: `trico_session=${token}` } });
    expect(r.status(), `${p} with a signed-out cookie`).toBe(401);
  }
});
