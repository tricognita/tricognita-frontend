import { test, expect, type Page } from "@playwright/test";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { newClient, login, post } from "../support/api";
import { signedIn, shot } from "../support/browser";

// Beta scope: MFA included; demo pages hidden or unavailable; AWS excluded; remediation OFF; exceptions unavailable
// unless proven. Each test drives the real product and asserts the user-visible state. LOCAL.
const main = (p: Page) => p.locator("main").first();

test.describe("exceptions and organisation settings are explicitly unavailable (A16, A24)", () => {
  test("Exceptions says 'Not available yet' for both lists and offers no working way to add one", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    await page.goto("/dashboard/assurance/exceptions");
    await expect(main(page).getByText("Not available yet")).toHaveCount(2);
    const add = main(page).getByRole("button", { name: /add exception/i });
    if (await add.count()) await expect(add.first()).toBeDisabled();
    await shot(page, "A16-exceptions-unavailable");
    // and the API behind it does not exist: nothing can be recorded by calling it directly
    const c = await newClient();
    await login(c, PERSONAS.adminA.email, PERSONA_PW);
    for (const m of ["POST", "PUT"] as const) {
      const r = await c.fetch("/api/exceptions", { method: m, data: { controlId: "TC-DATA-02", reason: "x", expires: "2027-01-01" } });
      expect([401, 403, 404, 405], `${m} /api/exceptions -> ${r.status()}`).toContain(r.status());
    }
  });

  test("Organisation settings says it is not available and that nothing is customer-configurable", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    await page.goto("/dashboard/admin/settings");
    await expect(main(page).getByText("Not available yet")).toBeVisible();
    await expect(main(page).getByText("Nothing is customer-configurable yet")).toBeVisible();
    await expect(main(page).getByRole("textbox")).toHaveCount(0);
  });
});

test.describe("AWS is excluded from the beta (A10)", () => {
  test("the Connect form cannot connect AWS: Save is disabled and the reason is stated", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    await page.goto("/dashboard/cloud-accounts");
    await page.getByRole("button", { name: /connect an account/i }).first().click();
    await page.getByRole("tab", { name: "Amazon Web Services" }).click();
    await expect(main(page).getByText(/Connecting is disabled/i)).toBeVisible({ timeout: 30_000 });
    // Go answers 403 provider_not_enabled_in_beta for the whole AWS path while ENABLE_AWS_PROVIDER is unset:
    // the panel says AWS is not part of the beta (not "not authorised", not a trust policy that cannot work).
    await expect(main(page).getByText(/not part of this private beta/i)).toBeVisible();
    await expect(page.getByLabel("Trust policy")).toHaveCount(0);
    await page.getByRole("textbox", { name: /^Name/ }).fill("aws-should-not-connect");
    await page.getByRole("textbox", { name: /Role ARN/ }).fill("arn:aws:iam::123456789012:role/x");
    await expect(page.getByRole("button", { name: "Save and test connection" })).toBeDisabled();
    await shot(page, "A10-aws-connect-disabled");
  });

  test("AWS is still offered as the FIRST, pre-selected provider (informational: scope says excluded)", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    await page.goto("/dashboard/cloud-accounts");
    await page.getByRole("button", { name: /connect an account/i }).first().click();
    const aws = page.getByRole("tab", { name: "Amazon Web Services" });
    const selected = (await aws.getAttribute("aria-selected")) === "true";
    test.info().annotations.push({ type: "finding", description: `AWS tab present=${await aws.count()} preselected=${selected}; beta scope excludes AWS but the UI still offers it first (it is disabled with an explicit reason)` });
    expect(await aws.count()).toBeGreaterThan(0);
  });

  test("the API refuses to store an AWS role while no platform identity exists, and stores nothing", async () => {
    const c = await newClient();
    await login(c, PERSONAS.adminA.email, PERSONA_PW);
    const label = `aws-probe-${Date.now()}`;
    const r = await post(c, "/api/credentials", { provider: "aws", label, role_arn: "arn:aws:iam::123456789012:role/x", region: "ap-south-1" });
    const list = JSON.stringify(await (await c.get("/api/cloud-accounts")).json());
    // disposable DB clean-up: never leave an AWS account that the scheduler could try to assume
    const { psql } = await import("../support/db");
    psql(`update cloud_credentials set enabled=false where label='${label}'`);
    expect(r.status, `an AWS credential was STORED by the API (UI disables it, server does not): ${JSON.stringify(r.body)}`).toBeGreaterThanOrEqual(400);
    expect(list).not.toContain(label);
  });
});

test.describe("automated remediation is OFF (A19)", () => {
  test("Remediation page: automated fixes are off, no switch is offered", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    await page.goto("/dashboard/remediation");
    await expect(main(page).getByText(/off until an administrator switches it on/i)).toBeVisible();
    await expect(main(page).getByRole("switch")).toHaveCount(0);
    await expect(main(page).getByRole("checkbox")).toHaveCount(0);
    await shot(page, "A19-remediation-off");
  });

  test("API: no automated fix is enabled; switching one on is refused (viewer/secops by role, admin without MFA), and nothing changes", async () => {
    const admin = await newClient();
    await login(admin, PERSONAS.adminA.email, PERSONA_PW);
    const before = await (await admin.get("/api/remediation/actions")).json();
    const actions = (before.actions ?? before) as Array<{ action?: string; id?: string; enabled?: boolean }>;
    expect(Array.isArray(actions)).toBe(true);
    expect(actions.filter((a) => a.enabled === true), "an automated fix is already enabled").toEqual([]);
    const name = actions[0]?.action ?? actions[0]?.id ?? "any-action";
    const adminPut = await admin.put(`/api/remediation/actions/${encodeURIComponent(name)}`);
    expect([403, 404, 409], `admin without MFA -> ${adminPut.status()} ${await adminPut.text()}`).toContain(adminPut.status());
    for (const who of ["secopsA", "viewerA"] as const) {
      const c = await newClient();
      await login(c, PERSONAS[who].email, PERSONA_PW);
      expect((await c.put(`/api/remediation/actions/${encodeURIComponent(name)}`)).status(), who).toBe(403);
    }
    const after = await (await admin.get("/api/remediation/actions")).json();
    expect(((after.actions ?? after) as any[]).filter((a) => a.enabled === true)).toEqual([]);
  });
});

test.describe("MFA is part of the beta (A2, A3)", () => {
  test("every role has 'Account security' in the product navigation", async ({ browser }) => {
    for (const who of ["adminA", "secopsA", "viewerA"] as const) {
      const { page, ctx } = await signedIn(browser, who);
      await page.goto("/dashboard/overview");
      await expect(page.getByRole("navigation", { name: "Product" }).getByRole("link", { name: "Account security" }), who).toBeVisible();
      await ctx.close();
    }
  });
});

// The legacy-route gate (F3) now has its own spec: tests/85-legacy-gate.spec.ts.
test.describe("registration (beta scope)", () => {
  test("registration is closed: the API refuses; the sign-in page still shows the 'Request an account' link (informational)", async ({ page }) => {
    const r = await post(await newClient(), "/api/auth/register", { email: "new.user@acme.e2e.test", password: "Some-Password-12345", name: "New" });
    expect([403, 404]).toContain(r.status);
    await page.goto("/login");
    const link = page.getByRole("link", { name: "Request an account" });
    test.info().annotations.push({ type: "finding", description: `register API -> ${r.status} ${JSON.stringify(r.body)}; sign-in page shows 'Request an account' link: ${(await link.count()) > 0}` });
  });
});
