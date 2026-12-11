import { test, expect, type Page } from "@playwright/test";
import { signedIn } from "../support/browser";

// LOCAL. A screen must never turn a failed or partial request into a reassuring "nothing here": a failed source is
// named, an error is an error, and "no findings" is not "passing" when controls were never assessed.

const main = (p: Page) => p.locator("main").first();
const fail = (status: number) => ({ status, contentType: "application/json", body: '{"error":"injected_failure"}' });

test("tenant B (nothing assessed): no findings is not presented as passing", async ({ browser }) => {
  const { page } = await signedIn(browser, "adminB");
  await page.goto("/dashboard/findings");
  await expect(main(page).getByText("No findings")).toBeVisible();
  await expect(main(page)).toContainText(/not been assessed yet, so this is not a clean result/);
  await expect(main(page)).not.toContainText("Every control in your baseline is passing");
});

test("control detail: an evidence failure is an error, not 'no evidence yet'", async ({ browser }) => {
  const { page } = await signedIn(browser, "adminA");
  await page.route("**/api/evidence", (r) => r.fulfill(fail(503)));
  await page.goto("/dashboard/controls/TC-DATA-02");
  await expect(main(page).getByText("Evidence could not be loaded").first()).toBeVisible();
  await expect(main(page)).not.toContainText("No evidence records for this control yet");
});

test("control detail: recorded history still shows when fixes cannot be loaded, and the gap is named", async ({ browser }) => {
  const { page } = await signedIn(browser, "adminA");
  await page.route("**/api/remediation", (r) => r.fulfill(fail(500)));
  await page.goto("/dashboard/controls/TC-DATA-02");
  await expect(main(page).getByText(/Partial history: .*fixes/)).toBeVisible();
  await expect(main(page)).not.toContainText("No history yet");
});

test("overview: a failed source makes 'Needs attention' say it is partial", async ({ browser }) => {
  const { page } = await signedIn(browser, "adminA");
  await page.route("**/api/remediation", (r) => r.fulfill(fail(500)));
  await page.goto("/dashboard/overview");
  await expect(main(page).getByText(/Partial list: .*fixes could not be loaded/)).toBeVisible();
});

test("overview: an evidence failure is not shown as 'recorded from the first verification'", async ({ browser }) => {
  const { page } = await signedIn(browser, "adminA");
  await page.route("**/api/evidence", (r) => r.fulfill(fail(503)));
  await page.goto("/dashboard/overview");
  await expect(main(page).getByText("Evidence could not be loaded")).toBeVisible();
});
