import { test, expect } from "@playwright/test";
import { signedIn, shot } from "../support/browser";
import { psql, tenantId } from "../support/db";
import { TENANT_A } from "../support/env";

// Code security in a real browser: scan a file, read the result, add components, the GitHub page. Every page is reached
// from the menu, and a role that may only read is offered nothing it may not do.

const WORKFLOW = "on: pull_request_target\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: example/action@v1\n";
const LOCK = JSON.stringify({ name: "e2e-shop", lockfileVersion: 3, packages: { "": { name: "e2e-shop" }, "node_modules/left-pad": { version: "1.3.0" } } });

test("a security operator scans a file, reads the result and adds components", async ({ browser }) => {
  const { page } = await signedIn(browser, "secopsA");
  await page.goto("/dashboard", { waitUntil: "domcontentloaded" });
  await page.getByRole("link", { name: "Code security" }).first().click();
  await expect(page.getByRole("heading", { name: "Code security", level: 1 })).toBeVisible();
  await page.locator('input[type="file"]').first().setInputFiles({ name: "ci.yml", mimeType: "text/yaml", buffer: Buffer.from(WORKFLOW) });
  await page.getByRole("button", { name: /scan|check|submit/i }).first().click();
  await page.getByRole("link", { name: /ci\.yml/ }).first().click();
  await expect(page.getByText(/not pinned to a commit/).first()).toBeVisible();
  await shot(page, "code-security_scan");

  await page.getByRole("link", { name: "Software components" }).first().click();
  await page.locator('input[type="file"]').first().setInputFiles({ name: "package-lock.json", mimeType: "application/json", buffer: Buffer.from(LOCK) });
  await page.getByRole("button", { name: /^add/i }).first().click();
  await expect(page.getByText("left-pad").first()).toBeVisible();
  await shot(page, "code-security_components");
});

test("the GitHub page shows the checks; an administrator sees the actions, a reader does not", async ({ browser }) => {
  const t = tenantId(TENANT_A.slug);
  psql(`insert into github_installations (installation_id, tenant_id, account_login, account_type, created_by) values (870001, '${t}', 'example-org', 'Organization', 'e2e') on conflict do nothing`);
  psql(`insert into github_pr_scans (tenant_id, installation_id, repository_id, repository, pr_number, base_sha, head_sha, status, conclusion, reason)
        values ('${t}', 870001, 42, 'example-org/shop', 7, repeat('b', 40), repeat('a', 40), 'failed', 'action_required', 'The check could not be completed.') on conflict do nothing`);
  const viewer = await signedIn(browser, "viewerA");
  await viewer.page.goto("/dashboard/code-security", { waitUntil: "domcontentloaded" });
  await expect(viewer.page.locator('input[type="file"]')).toHaveCount(0);
  await viewer.page.getByRole("link", { name: "GitHub", exact: true }).first().click();
  await expect(viewer.page.getByText("example-org/shop #7")).toBeVisible();
  await expect(viewer.page.getByText("Could not be checked")).toBeVisible();
  for (const name of [/Connect GitHub/, /Disconnect/, /Save policy/, /through/]) await expect(viewer.page.getByRole("button", { name })).toHaveCount(0);

  const { page } = await signedIn(browser, "adminA");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/dashboard/code-security/github", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("example-org/shop #7")).toBeVisible();
  await page.getByLabel(/Block pull requests that bring in new problems/).check();
  await page.getByLabel("Block by severity").selectOption("HIGH");
  await page.getByRole("button", { name: "Save policy" }).click();
  // This administrator signed in without a second factor, which the API requires; the page has to say so.
  await expect(page.getByText(/two-step verification/).first()).toBeVisible();
  await shot(page, "code-security_github");
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "code-security_github_mobile");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  expect(errors).toEqual([]);
});
