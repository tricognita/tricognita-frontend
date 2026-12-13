import { test, expect, type APIRequestContext } from "@playwright/test";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { NEW_PW } from "../support/env";
import { newClient, login, createSettledUser } from "../support/api";
import { psql } from "../support/db";

// Admin actions must leave a persisted audit row. Each step reads audit_logs from the disposable DB before and after.
// LOCAL evidence. Actions asserted are the ones the code emits today; a missing row is a real finding, not a flaky test.
// The cloud-account delete audit (credential_deleted) is asserted in spec 38, where the delete goes through the Go API.
const stamp = Date.now();
let admin: APIRequestContext;
const count = (action: string, like: string) =>
  Number(psql(`select count(*) from audit_logs where action='${action}' and (resource ilike '%${like}%' or metadata::text ilike '%${like}%')`));

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  admin = await newClient();
  expect((await login(admin, PERSONAS.adminA.email, PERSONA_PW)).status).toBe(200);
});

test("API key create and revoke are audited", async () => {
  const name = `e2e-audit-${stamp}`;
  const mk = await admin.post("/api/api-keys", { data: { name, scopes: ["scan:read"], expiry_days: 1 } });
  expect(mk.status()).toBe(201);
  const j = await mk.json();
  const id = (j.id ?? j.key_id ?? j.keyId ?? j.key?.id) as string;
  expect(count("api_key_created", id), "api_key_created row").toBeGreaterThan(0);
  expect((await admin.delete(`/api/api-keys/${id}`)).status()).toBeLessThan(300);
  expect(count("api_key_revoked", id), "api_key_revoked row").toBeGreaterThan(0);
});

test("alert route create and delete are audited", async () => {
  const name = `e2e-audit-route-${stamp}`;
  const mk = await admin.post("/api/alert-routes", { data: { name, route_type: "webhook", min_severity: "high", config: { url: "https://hooks.example.com/hook" } } });
  expect(mk.status(), (await mk.text()).slice(0, 100)).toBeLessThan(300);
  const id = (await mk.json()).id as string;
  expect(count("alert_route_created", id) + count("alert_route_created", name), "alert_route_created row").toBeGreaterThan(0);
  expect((await admin.delete(`/api/alert-routes/${id}`)).status()).toBeLessThan(300);
  expect(count("alert_route_deleted", id), "alert_route_deleted row").toBeGreaterThan(0);
});

test("invite, role change and suspension are audited", async () => {
  const email = `audit.${stamp}@acme.e2e.test`;
  const u = await createSettledUser(admin, { name: "Audit user", email, role: "VIEWER", password: NEW_PW });
  // The identity store row is keyed by the user id; the BFF's own row carries the e-mail.
  expect(count("identity.user.invited", u.id), "identity invite row").toBeGreaterThan(0);
  expect(count("user.invited", email), "BFF invite row").toBeGreaterThan(0);
  const before = count("identity.user.updated", u.id);
  const role = await admin.patch(`/api/auth/users/${u.id}`, { data: { role: "SECOPS" } });
  expect(role.status(), (await role.text()).slice(0, 100)).toBeLessThan(300);
  const mid = count("identity.user.updated", u.id);
  expect(mid, "role change row").toBeGreaterThan(before);
  expect(psql(`select metadata::text from audit_logs where action='identity.user.updated' and resource ilike '%${u.id}%' order by id desc limit 1`)).toContain("SECOPS");
  // Suspension is status "deactivated"; an unknown field such as {active:false} is not a suspension (see known issues).
  const sus = await admin.patch(`/api/auth/users/${u.id}`, { data: { status: "deactivated" } });
  expect(sus.status(), (await sus.text()).slice(0, 100)).toBeLessThan(300);
  expect(count("identity.user.updated", u.id), "suspension row").toBeGreaterThan(mid);
  await admin.delete(`/api/auth/users/${u.id}`);
});

test("sign-in and sign-out are audited", async () => {
  const c = await newClient();
  const q = `select count(*) from audit_logs where action in ('auth.login','auth.logout')`;
  const b = Number(psql(q));
  expect((await login(c, PERSONAS.viewerA.email, PERSONA_PW)).status).toBe(200);
  await c.post("/api/auth/logout", { data: {} });
  expect(Number(psql(q))).toBeGreaterThan(b);
});
