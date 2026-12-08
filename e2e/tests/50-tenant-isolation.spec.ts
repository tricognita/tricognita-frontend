import { test, expect } from "@playwright/test";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { TENANT_B } from "../support/env";
import { newClient, login, get } from "../support/api";
import { signedIn } from "../support/browser";
import { goClient } from "../support/go";
import { mintJit } from "../support/jit";
import { tenantId } from "../support/db";

// Matrix A6 (tenant isolation). Tenant A (e2e-acme) has SEEDED synthetic history; tenant B (e2e-globex) has none.
// Checks go through (1) the BFF as the browser would, (2) the Go API directly with a session token, (3) the pages.
async function client(who: keyof typeof PERSONAS) {
  const c = await newClient();
  const r = await login(c, PERSONAS[who].email, PERSONA_PW);
  expect(r.status).toBe(200);
  // The Go API takes the BFF-minted token, not the browser cookie: mint an equivalent one for the persona.
  const p = PERSONAS[who];
  const token = mintJit({ sub: p.email, tenant: p.tenant, role: p.role, mfa: p.role === "ADMIN" || p.role === "SECOPS" });
  return { c, token };
}

test.describe("A6 tenant isolation", () => {
  test("each organisation's admin sees only its own users", async () => {
    const a = await client("adminA"), b = await client("adminB");
    const la = ((await get(a.c, "/api/auth/users")).body.users as any[]).map((u) => u.email);
    const lb = ((await get(b.c, "/api/auth/users")).body.users as any[]).map((u) => u.email);
    expect(la).toContain(PERSONAS.viewerA.email);
    expect(la.filter((e) => e.includes("globex"))).toEqual([]);
    expect(lb).toContain(PERSONAS.viewerB.email);
    expect(lb.filter((e) => e.includes("acme"))).toEqual([]);
  });

  test("an admin cannot change, reset or remove another organisation's user, nor invite into it", async () => {
    const a = await client("adminA"), b = await client("adminB");
    const idB = ((await get(b.c, "/api/auth/users")).body.users as any[]).find((u) => u.email === PERSONAS.viewerB.email).id;
    const statuses: Record<string, number> = {};
    statuses.patchRole = (await a.c.patch(`/api/auth/users/${idB}`, { data: { role: "ADMIN" } })).status();
    statuses.disable = (await a.c.patch(`/api/auth/users/${idB}`, { data: { status: "deactivated" } })).status();
    statuses.reset = (await a.c.post("/api/auth/admin-reset-password", { data: { userId: idB, tempPassword: "Attacker-Temp-Pw-1234" } })).status(); // gitleaks:allow
    statuses.remove = (await a.c.delete(`/api/auth/users/${idB}`)).status();
    statuses.inviteIntoB = (await a.c.post("/api/auth/users", { data: { email: "intruder@globex.e2e.test", name: "Intruder", role: "ADMIN", tenantId: TENANT_B.slug } })).status();
    for (const k of ["patchRole", "disable", "reset", "remove"]) expect([403, 404], `${k} -> ${statuses[k]}`).toContain(statuses[k]);
    expect(statuses.inviteIntoB).toBe(403);
    // and nothing happened to B's user: it still signs in with its own password, still a VIEWER
    const still = await client("viewerB");
    const me = await get(still.c, "/api/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.role).toBe("VIEWER");
  });

  test("seeded results are visible to tenant A and to nobody else (BFF and Go API directly)", async () => {
    const a = await client("adminA"), b = await client("adminB");
    const viaBffA = await a.c.get("/api/controls/TC-DATA-02/results");
    const viaBffB = await b.c.get("/api/controls/TC-DATA-02/results");
    expect(viaBffA.status()).toBe(200);
    expect(await viaBffA.text()).toContain("azure_storage_account");
    expect(viaBffB.status()).toBe(200);
    expect(await viaBffB.text()).not.toContain("azure_storage_account");

    const goA = await goClient(a.token), goB = await goClient(b.token);
    const ra = await goA.get("/api/controls/TC-DATA-02/results");
    const rb = await goB.get("/api/controls/TC-DATA-02/results");
    expect(ra.status()).toBe(200);
    expect(await ra.text()).toContain("azure_storage_account");
    expect(await rb.text()).not.toContain("azure_storage_account");
  });

  test("the Go API ignores a tenant the caller names: headers and query parameters cannot widen scope", async () => {
    const b = await client("adminB");
    const aId = tenantId("e2e-acme");
    const spoof = await goClient(b.token, { "X-Tenant-ID": aId, "X-Tenant": "e2e-acme", "X-Forwarded-Tenant": aId });
    for (const path of [`/api/controls/TC-DATA-02/results?tenant_id=${aId}`, `/api/findings?tenant=${aId}`, `/api/verification-runs?tenant_id=${aId}`, `/api/cloud-accounts?tenant=e2e-acme`]) {
      const r = await spoof.get(path);
      expect(r.status(), `${path} must answer (200) with B's own, empty view`).toBe(200);
      const t = await r.text();
      expect(t, path).not.toContain("azure_storage_account");
      expect(t, path).not.toContain("Seeded synthetic account");
    }
  });

  test("the Go API refuses no token, a tampered token and a token with a changed tenant", async () => {
    const a = await client("adminA");
    expect((await (await goClient()).get("/api/controls")).status()).toBe(401);
    expect((await (await goClient(a.token)).get("/api/controls")).status(), "positive control: the minted token is accepted").toBe(200);
    const [head, payload, sig] = a.token.split(".");
    const body = JSON.parse(Buffer.from(payload, "base64url").toString());
    body.tenant_id = "e2e-globex"; // change the tenant, keep the old signature
    const forged = `${head}.${Buffer.from(JSON.stringify(body)).toString("base64url")}.${sig}`;
    expect((await (await goClient(forged)).get("/api/controls")).status()).toBe(401);
    expect((await (await goClient(a.token.slice(0, -4) + "AAAA")).get("/api/controls")).status()).toBe(401);
    const wrongSigner = mintJit({ sub: PERSONAS.adminA.email, tenant: "e2e-acme", role: "ADMIN", signingValue: "x".repeat(40) });
    expect((await (await goClient(wrongSigner)).get("/api/controls")).status()).toBe(401);
    const expired = mintJit({ sub: PERSONAS.adminA.email, tenant: "e2e-acme", role: "ADMIN", ttlSeconds: -120 });
    expect((await (await goClient(expired)).get("/api/controls")).status()).toBe(401);
    const unknownTenant = mintJit({ sub: PERSONAS.adminA.email, tenant: "no-such-tenant", role: "ADMIN" });
    // A real user's token without the issue time of its session cannot be checked against the account's cut-off: void.
    const noSat = mintJit({ sub: PERSONAS.adminA.email, tenant: "e2e-acme", role: "ADMIN", sat: 0 });
    {
      const r = await (await goClient(noSat)).get("/api/controls");
      expect(r.status(), "a user token without sat").toBe(401);
      expect(((await r.json().catch(() => ({}))) as { error?: string }).error).toBe("session_revoked");
    }
    const ut = await (await goClient(unknownTenant)).get("/api/controls/TC-DATA-02/results");
    expect(ut.status(), "a tenant that does not exist gets no data").not.toBe(200);
  });

  test("API keys are tenant-scoped: B cannot see or revoke A's key; the key reads only its own tenant; revoked means refused", async () => {
    const a = await client("adminA"), b = await client("adminB");
    const mk = await a.c.post("/api/api-keys", { data: { name: "e2e-isolation-key", scopes: ["scan:read"], expiry_days: 1 } });
    expect(mk.status()).toBe(201);
    const issued = await mk.json();
    const value = JSON.stringify(issued).match(/tck_[0-9a-f]{64}/)?.[0] as string;
    const id = (issued.id ?? issued.key_id ?? issued.keyId ?? issued.key?.id) as string;
    expect(value, "the one-time value").toBeTruthy();
    expect(id, "key id").toBeTruthy();
    const listB = JSON.stringify(await (await b.c.get("/api/api-keys")).json());
    expect(listB).not.toContain("e2e-isolation-key");
    expect([403, 404]).toContain((await b.c.delete(`/api/api-keys/${id}`)).status());
    const go = await goClient(undefined, { Authorization: `Bearer ${value}` });
    const r = await go.get("/api/v1/controls");
    expect(r.status()).toBe(200);
    const txt = await r.text();
    console.log("V1_CONTROLS", txt.slice(0, 400));
    expect(txt).toMatch(/DRIFTED|FAIL/);
    expect((await a.c.delete(`/api/api-keys/${id}`)).status()).toBeLessThan(300);
    expect((await go.get("/api/v1/controls")).status()).toBe(401);
  });

  test("audit trail: B's feed never contains A's events", async () => {
    const a = await client("adminA"), b = await client("adminB");
    const ta = await (await a.c.get("/api/audit/events")).text();
    const tb = await (await b.c.get("/api/audit/events")).text();
    expect(ta).toContain("acme.e2e.test");
    expect(tb).not.toContain("acme.e2e.test");
  });

  test("pages: A's Findings list shows the seeded finding, B's shows an empty state, and B cannot open A's finding by URL", async ({ browser }) => {
    const A = await signedIn(browser, "adminA"), B = await signedIn(browser, "adminB");
    await A.page.goto("/dashboard/findings");
    await expect(A.page.getByText(/urn:seed:storage|TC-DATA-02/).first()).toBeVisible();
    const href = await A.page.locator('a[href^="/dashboard/findings/"]').first().getAttribute("href");
    expect(href, "a link to the seeded finding").toBeTruthy();
    await B.page.goto("/dashboard/findings");
    await expect(B.page.getByText("No findings", { exact: false }).first()).toBeVisible();
    await expect(B.page.getByText(/eastasia|azure_storage_account/)).toHaveCount(0);
    await B.page.goto(href!);
    await B.page.waitForLoadState("networkidle");
    await expect(B.page.locator("body")).not.toContainText("azure_storage_account");
    await expect(B.page.locator("body")).not.toContainText("eastasia");
    await expect(B.page.locator("body")).not.toContainText("Seeded synthetic account");
  });
});
