import { test, expect, type APIRequestContext } from "@playwright/test";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { NEW_PW } from "../support/env";
import { newClient, login, createSettledUser } from "../support/api";

// An administrator's update must either do what it says or be refused. Before this contract, {active:false} returned 200
// and changed nothing, so an account could look suspended while still signing in. LOCAL evidence.
const stamp = Date.now();
let admin: APIRequestContext;
let target: { id: string; email: string };

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  admin = await newClient();
  expect((await login(admin, PERSONAS.adminA.email, PERSONA_PW)).status).toBe(200);
  const email = `contract.${stamp}@acme.e2e.test`;
  const u = await createSettledUser(admin, { name: "Contract user", email, role: "VIEWER", password: NEW_PW });
  target = { id: u.id, email };
});
test.afterAll(async () => { if (target) await admin.delete(`/api/auth/users/${target.id}`); });

async function canSignIn(): Promise<boolean> {
  const c = await newClient();
  const r = await login(c, target.email, NEW_PW);
  await c.dispose();
  return r.status === 200;
}

for (const method of ["patch", "put"] as const) {
  test(`${method.toUpperCase()}: an unknown field is refused, not silently ignored (and the account is untouched)`, async () => {
    const r = await admin[method](`/api/auth/users/${target.id}`, { data: { active: false } });
    expect(r.status(), await r.text()).toBe(400);
    expect((await r.json()).error).toBe("unsupported_field");
    expect(await canSignIn(), "the account was not suspended").toBe(true);
  });

  test(`${method.toUpperCase()}: a known field next to an unknown one is refused whole; nothing is applied`, async () => {
    const r = await admin[method](`/api/auth/users/${target.id}`, { data: { role: "SECOPS", suspended: true } });
    expect(r.status()).toBe(400);
    const list = await (await admin.get("/api/auth/users")).json();
    const row = (list.users ?? list).find((u: { id: string }) => u.id === target.id);
    expect(row.role, "role not changed by a refused request").toBe("VIEWER");
  });

  test(`${method.toUpperCase()}: an empty body or a non-object body is refused`, async () => {
    expect((await admin[method](`/api/auth/users/${target.id}`, { data: {} })).status()).toBe(400);
    expect((await admin[method](`/api/auth/users/${target.id}`, { data: [1, 2] })).status()).toBe(400);
  });
}

test("the supported fields still work: status deactivated blocks sign-in, active restores it", async () => {
  const off = await admin.patch(`/api/auth/users/${target.id}`, { data: { status: "deactivated" } });
  expect(off.status(), await off.text()).toBe(200);
  expect(await canSignIn(), "deactivated user cannot sign in").toBe(false);
  const on = await admin.put(`/api/auth/users/${target.id}`, { data: { status: "active" } });
  expect(on.status(), await on.text()).toBe(200);
  expect(await canSignIn(), "reactivated user can sign in").toBe(true);
});
