import { test, expect } from "@playwright/test";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { NEW_PW } from "../support/env";
import { newClient, login, get, post } from "../support/api";
import { signedIn, shot } from "../support/browser";

// Matrix A8 (invite) + A4 (admin-assisted password reset, forced change). LOCAL, synthetic users.
const stamp = Date.now();
const invitee = { name: `Invitee ${stamp}`, email: `invitee.${stamp}@acme.e2e.test` };

test.describe.serial("A8 invitation -> A4 temporary password -> forced change", () => {
  let tempPw = "";

  test("an ADMIN invites a user from the Users screen; the invitee cannot sign in yet", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    await page.goto("/dashboard/admin/users");
    await page.getByRole("textbox", { name: "Name", exact: true }).fill(invitee.name);
    await page.getByRole("textbox", { name: "Email", exact: true }).fill(invitee.email);
    await page.getByRole("combobox", { name: "Role" }).last().selectOption({ label: "VIEWER: Read-only" });
    await page.getByRole("button", { name: "Create user" }).click();
    const row = page.getByRole("listitem").filter({ hasText: invitee.email });
    await expect(row).toBeVisible();
    await shot(page, "A8-users-after-invite");
    // an invite carries no password: sign-in must fail until an admin sets a temporary one
    const c = await newClient();
    const r = await login(c, invitee.email, "Anything-12345-abc");
    expect(r.status).toBe(401);
  });

  test("the ADMIN sets a temporary password in the UI; it is shown once", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    await page.goto("/dashboard/admin/users");
    const row = page.getByRole("listitem").filter({ hasText: invitee.email });
    await row.getByRole("button", { name: "Set temporary password" }).click();
    const code = row.locator("code");
    await expect(code).toBeVisible();
    tempPw = (await code.innerText()).trim();
    expect(tempPw.length).toBeGreaterThanOrEqual(12);
    await row.getByRole("button", { name: "I have copied it" }).click();
    await expect(code).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("listitem").filter({ hasText: invitee.email }).getByText(/must set a new password/i)).toBeVisible();
  });

  test("first sign-in with the temporary password is forced through the password change; no other page opens", async ({ page }) => {
    await page.goto("/login");
    await page.locator("#email").fill(invitee.email);
    await page.locator("#password").fill(tempPw);
    await page.getByRole("button", { name: "Sign in to Tricognita" }).click();
    await page.waitForURL(/\/reset-password/);
    await expect(page.getByRole("heading", { name: /Security Rotation Required/ })).toBeVisible();
    await shot(page, "A4-forced-password-change");
    // the rest of the product is closed until the password is changed
    await page.goto("/dashboard/overview");
    await expect(page).toHaveURL(/\/reset-password/);
    const api = await page.request.get("/api/controls");
    expect(api.status()).toBe(403);
    expect((await api.json()).error).toBe("password_reset_required");

    const pw = page.locator("input[type=password]");
    // too short
    await pw.nth(0).fill("short1");
    await pw.nth(1).fill("short1");
    await page.getByRole("button", { name: /Secure Account/ }).click();
    await expect(page.locator("form").getByText(/12|short|at least/i).first()).toBeVisible();
    await expect(page).toHaveURL(/\/reset-password/);
    // mismatch
    await pw.nth(0).fill(NEW_PW);
    await pw.nth(1).fill(NEW_PW + "x");
    await page.getByRole("button", { name: /Secure Account/ }).click();
    await expect(page.locator("form").getByText(/match/i).first()).toBeVisible();
    await expect(page).toHaveURL(/\/reset-password/);
    // valid
    await pw.nth(1).fill(NEW_PW);
    await page.getByRole("button", { name: /Secure Account/ }).click();
    await page.waitForURL(/\/login/);
  });

  test("the temporary password no longer works; the new one does; the invitee is a VIEWER in tenant A", async ({ page }) => {
    const c = await newClient();
    expect((await login(c, invitee.email, tempPw)).status).toBe(401);
    await page.goto("/login");
    await page.locator("#email").fill(invitee.email);
    await page.locator("#password").fill(NEW_PW);
    await page.getByRole("button", { name: "Sign in to Tricognita" }).click();
    await page.waitForURL(/\/dashboard\/overview/);
    await expect(page.getByRole("link", { name: "Users" })).toHaveCount(0);
    const me = await get(page.request, "/api/auth/me");
    expect(me.body.role).toBe("VIEWER");
  });

  test("clean-up: the ADMIN removes the invitee", async () => {
    const c = await newClient();
    await login(c, PERSONAS.adminA.email, PERSONA_PW);
    const list = await get(c, "/api/auth/users");
    const id = (list.body.users as any[]).find((u) => u.email === invitee.email)?.id;
    expect(id).toBeTruthy();
    const d = await c.delete(`/api/auth/users/${id}`);
    expect([200, 204]).toContain(d.status());
    expect((await login(await newClient(), invitee.email, NEW_PW)).status).toBe(401);
    void post;
  });
});
