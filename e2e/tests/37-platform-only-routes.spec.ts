import { test, expect } from "@playwright/test";
import { newClient, login, get } from "../support/api";
import { PLATFORM_EMAIL, PERSONA_PW } from "../support/env";
import { PERSONAS, readState } from "../support/personas";

// A customer's ADMIN (and SECOPS) must not reach routes that hold platform-wide or server-file data:
// /api/system-health (+/e2e), /api/email-logs (every tenant's outgoing mail), /api/export (one report file on the
// server's disk). Enforced at the edge (PLATFORM_ONLY_API) and again in each handler. LOCAL evidence.
const ROUTES = ["/api/system-health", "/api/system-health/e2e", "/api/email-logs", "/api/export?format=json"];

for (const persona of ["adminA", "secopsA", "adminB"] as const) {
  test(`${persona} (customer tenant) is refused on every platform-only route`, async () => {
    const c = await newClient();
    expect((await login(c, PERSONAS[persona].email, PERSONA_PW)).status).toBe(200);
    for (const p of ROUTES) {
      const r = await get(c, p);
      expect(r.status, `${persona} GET ${p} -> ${r.status} ${JSON.stringify(r.body).slice(0, 80)}`).toBe(403);
    }
    await c.dispose();
  });
}

test("an unauthenticated caller is refused too", async () => {
  const c = await newClient();
  for (const p of ROUTES) expect([401, 403], p).toContain((await get(c, p)).status);
  await c.dispose();
});

test("the platform administrator is not locked out of them (not 401/403)", async () => {
  const st = readState();
  test.skip(!st.platformMfaSecret, "platform MFA not enrolled");
  const c = await newClient();
  expect((await login(c, PLATFORM_EMAIL, PERSONA_PW, st.platformMfaSecret)).status).toBe(200);
  for (const p of ["/api/email-logs", "/api/system-health/e2e"]) {
    const r = await get(c, p);
    expect([401, 403], `platform GET ${p} -> ${r.status}`).not.toContain(r.status);
  }
  await c.dispose();
});
