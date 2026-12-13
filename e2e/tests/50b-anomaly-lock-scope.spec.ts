import { test, expect } from "@playwright/test";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { newClient, login, get } from "../support/api";
import { goClient } from "../support/go";

// LOCAL, real Go API with the BFF's Redis. Go's anomaly engine (api/anomaly.go) locks a client address for 15 minutes
// after 5 authentication failures within a minute. This pins two facts the release depends on:
//  1. the lock is live (it needs Redis; before Go shared the BFF's Redis it silently did nothing);
//  2. it falls on the attacking address, not on the BFF: signed-in users keep working while an outside address is
//     locked out. (Production caveat, not testable here: all BFF->Go calls share Vercel's egress addresses, so five
//     malformed BFF tokens in a minute — e.g. a signing-secret mismatch during rotation — would lock every user.)

test("five bad tokens from one outside address lock that address, and only that address", async () => {
  const attacker = "203.0.113.254";
  for (let i = 0; i < 5; i++) {
    const go = await goClient(`not.a.token${i}`, { "X-Real-IP": attacker });
    expect((await go.get("/api/controls")).status(), `attempt ${i + 1}`).toBe(401);
  }
  const locked = await (await goClient("not.a.token", { "X-Real-IP": attacker })).get("/api/controls");
  expect(locked.status()).toBe(429);
  expect(((await locked.json().catch(() => ({}))) as { error?: string }).error).toBe("temporarily_locked_due_to_anomalous_activity");

  // The BFF (a different address) is unaffected: a signed-in user still reads through it.
  const user = await newClient();
  expect((await login(user, PERSONAS.adminA.email, PERSONA_PW)).status).toBe(200);
  const r = await get(user, "/api/controls");
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  // And another outside address is not locked either.
  const other = await (await goClient(undefined, { "X-Real-IP": "203.0.113.253" })).get("/api/controls");
  expect(other.status(), "no token from a clean address is a plain 401, not a lock").toBe(401);
});
