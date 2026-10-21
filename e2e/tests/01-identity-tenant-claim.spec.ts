import { test, expect } from "@playwright/test";
import { newClient, login, post } from "../support/api";
import { PLATFORM_EMAIL, PERSONA_PW } from "../support/env";
import { readState } from "../support/personas";
import { totp } from "../support/totp";

/**
 * Regression guard for finding F1 (handoffs/E.md). Canonical contract (handoffs/R-contract.md): with
 * IDENTITY_SOURCE=postgres Go returns tenant_id = the tenant SLUG, which the BFF platform checks compare to
 * "tricognita-global". Fuller coverage is in 02-platform-admin.spec.ts. This spec signs in through the real browser form as the platform ADMIN (with MFA) and asks for a
 * platform-only page and API. PASS means the session carries the platform tenant identity.
 */
test.describe("identity: session tenant identity (Postgres identity source)", () => {
  test("platform ADMIN with MFA is recognised as the platform tenant (API)", async () => {
    const st = readState();
    test.skip(!st.platformMfaSecret, "platform MFA not enrolled yet (run global setup first)");
    const c = await newClient();
    const r = await login(c, PLATFORM_EMAIL, PERSONA_PW, st.platformMfaSecret);
    expect(r.status).toBe(200);
    const t = await post(c, "/api/admin/platform/tenants", { name: "probe-tenant", slug: "e2e-probe-ten" });
    expect(t.status, `platform tenant creation answered ${t.status} ${JSON.stringify(t.body)}`).not.toBe(403);
  });

  test("platform ADMIN opens a platform-only console in the browser", async ({ page }) => {
    const st = readState();
    test.skip(!st.platformMfaSecret, "platform MFA not enrolled yet");
    await page.goto("/login");
    await page.locator("#email").fill(PLATFORM_EMAIL);
    await page.locator("#password").fill(PERSONA_PW);
    await page.getByRole("button", { name: "Sign in to Tricognita" }).click();
    await page.locator("#mfaCode").fill(await totp(st.platformMfaSecret!));
    await page.getByRole("button", { name: "Verify" }).click();
    await page.waitForURL(/\/dashboard/);
    await page.goto("/dashboard/admin/platform");
    await expect(page, "redirected away: platform console denied to the platform admin").not.toHaveURL(/denied=/);
  });
});
