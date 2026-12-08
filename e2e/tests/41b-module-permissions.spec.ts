import { test, expect } from "@playwright/test";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { NEW_PW } from "../support/env";
import { newClient, login, createSettledUser, get } from "../support/api";

// RC-3 P0-3: module authorization is enforced server-side from the LIVE grant, in the BFF (this spec) and in Go
// (api/modules_test.go). LOCAL, synthetic users. A module-gated path answers 403 module_not_permitted before any
// handler runs; a granted module never produces that error; changes apply on the next request (no token claim to expire).
const stamp = Date.now();
const user = { name: `Module User ${stamp}`, email: `mod.${stamp}@acme.e2e.test`, role: "SECOPS" };
const GATED = "/api/threatintel/lookup";   // module "Threat Intel"
const OTHER = "/api/findings";             // module "Findings"
let admin: Awaited<ReturnType<typeof newClient>>;
let userId = "";

async function put(modules: unknown) {
  const r = await admin.put(`/api/auth/users/${userId}`, { data: { modules } });
  return { status: r.status(), body: (await r.json().catch(() => ({}))) as Record<string, unknown> };
}
async function denied(c: Awaited<ReturnType<typeof newClient>>, path: string) {
  const r = await get(c, path);
  return r.status === 403 && r.body.error === "module_not_permitted";
}

test.describe.serial("module permissions", () => {
  test.beforeAll(async () => {
    admin = await newClient();
    await login(admin, PERSONAS.adminA.email, PERSONA_PW);
    userId = (await createSettledUser(admin, { ...user, password: NEW_PW })).id;
  });

  test("a new user gets the role default (no Settings, no Users), stored explicitly", async () => {
    const r = await admin.get("/api/auth/users");
    const u = ((await r.json()) as { users: Array<{ id: string; modules?: string[] }> }).users.find((x) => x.id === userId);
    expect(u?.modules ?? []).toHaveLength(14);
    expect(u?.modules).not.toContain("Settings");
    expect(u?.modules).not.toContain("Users");
  });

  test("unknown or duplicate module ids are refused on update and on invite", async () => {
    expect((await put(["Findings", "Nope"])).status).toBe(400);
    expect((await put(["Findings", "Findings"])).status).toBe(400);
    expect((await put("Findings")).status).toBe(400);
    const inv = await admin.post("/api/auth/users", { data: { email: `bad.${stamp}@acme.e2e.test`, name: "Bad Mods", role: "VIEWER", modules: ["Nope"] } });
    expect(inv.status()).toBe(400);
  });

  test("a restricted grant: the gated module is refused with module_not_permitted, the granted one is not", async () => {
    expect((await put(["Findings"])).status).toBe(200);
    const c = await newClient();
    expect((await login(c, user.email, NEW_PW)).status).toBe(200);
    await expect.poll(() => denied(c, GATED), { timeout: 15_000 }).toBe(true);
    expect(await denied(c, OTHER)).toBe(false);
  });

  test("granting the module takes effect on the user's next request; removing it takes effect again", async () => {
    const c = await newClient();
    await login(c, user.email, NEW_PW);
    expect((await put(["Findings", "Threat Intel"])).status).toBe(200);
    await expect.poll(() => denied(c, GATED), { timeout: 15_000 }).toBe(false);
    expect((await put(["Findings"])).status).toBe(200);
    await expect.poll(() => denied(c, GATED), { timeout: 15_000 }).toBe(true);
  });

  test("an empty list grants a non-ADMIN nothing; an ADMIN is never restricted by a list", async () => {
    expect((await put([])).status).toBe(200);
    const c = await newClient();
    await login(c, user.email, NEW_PW);
    await expect.poll(() => denied(c, OTHER), { timeout: 15_000 }).toBe(true);
    const a = await newClient();
    await login(a, PERSONAS.adminA.email, PERSONA_PW);
    expect(await denied(a, GATED)).toBe(false);
    expect(await denied(a, OTHER)).toBe(false);
  });

  test("clean-up: the ADMIN removes the user", async () => {
    const r = await admin.delete(`/api/auth/users/${userId}`);
    expect([200, 204]).toContain(r.status());
  });
});
