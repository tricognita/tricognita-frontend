import { test, expect, type Page, type Route } from "@playwright/test";
import { signedIn } from "../support/browser";

// LOCAL. Workflow states that must tell the truth: a failed resource list is named, the API host is the configured
// one or none, copy never points at steps that are not there, and a decision on a fix sends the approver's reason
// once, shows nothing before the server confirms it, and refreshes what it changed.
//
// The pending fix is a DETERMINISTIC FIXTURE served by route interception: creating a real one needs an enabled,
// allow-listed cloud action, which this stack does not have. The server's own rules (a reason is required, a decided
// fix cannot be decided again) are proven against Postgres in the Go suite (TestRemediationReject_RequiresReason).

const main = (p: Page) => p.locator("main").first();
const fail = (status: number) => ({ status, contentType: "application/json", body: '{"error":"injected_failure"}' });

test.describe("resource lists", () => {
  test("control detail: a failed results request is an error, not 'no resources in scope'", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    await page.route("**/api/controls/TC-DATA-02/results", (r) => r.fulfill(fail(500)));
    await page.goto("/dashboard/controls/TC-DATA-02");
    await expect(main(page).getByText("Results could not be loaded", { exact: true })).toBeVisible();
    await expect(main(page)).not.toContainText("No resources in scope");
  });

  test("control detail: resources are named from the control's own response", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    // The account-wide list failing must not unname this control's rows any more.
    await page.route("**/api/controls/TC-LOG-01/results", (r) => r.fulfill(fail(500)));
    await page.goto("/dashboard/controls/TC-DATA-02");
    await expect(main(page).getByText("azure_storage_account").first()).toBeVisible();
    await expect(main(page)).not.toContainText("Name not reported");
  });

  test("findings: a partly failed resource list is announced, not shown as complete", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    await page.route("**/api/controls/TC-LOG-01/results", (r) => r.fulfill(fail(503)));
    await page.goto("/dashboard/findings");
    await expect(main(page).getByText(/Resource names could not be loaded/)).toBeVisible();
    await expect(main(page).getByRole("button", { name: "Try again" })).toBeVisible();
  });

  test("findings: with every source loaded there is no notice", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    await page.goto("/dashboard/findings");
    await expect(main(page).getByText(/2 open of 2 recorded/)).toBeVisible();
    await expect(main(page)).not.toContainText("Resource names could not be loaded");
  });
});

test("API keys: the host is the configured public one, never the server's own API address", async ({ browser }) => {
  const { page } = await signedIn(browser, "adminA");
  await page.goto("/dashboard/admin/api-keys");
  const note = main(page).getByTestId("api-base-url");
  await expect(note).toBeVisible();
  // This stack sets no PUBLIC_API_BASE_URL; its SENTINEL_API_URL is a loopback origin that must not leak here.
  await expect(note).toContainText("not configured");
  await expect(main(page)).not.toContainText("127.0.0.1");
  await expect(main(page)).not.toContainText("localhost");
});

test("finding detail: no copy refers to steps that are not shown", async ({ browser }) => {
  const { page } = await signedIn(browser, "adminA");
  await page.goto("/dashboard/findings");
  await main(page).locator('a[href^="/dashboard/findings/TC-DATA-02"]').first().click();
  await page.waitForURL(/\/dashboard\/findings\/TC-DATA-02/);
  await expect(main(page).getByText("No remediation steps recorded")).toBeVisible();
  await expect(main(page)).not.toContainText("steps below");
  await expect(main(page)).not.toContainText("Apply these steps");
});

test.describe("verification tooltip", () => {
  for (const path of ["/dashboard/overview", "/dashboard/assurance/verification"]) {
    test(`${path}: the disabled whole-baseline button points to Verify now, which exists`, async ({ browser }) => {
      const { page } = await signedIn(browser, "adminA");
      await page.goto(path);
      const btn = main(page).getByRole("button", { name: "Run verification" });
      await expect(btn).toBeDisabled();
      const title = (await btn.getAttribute("title")) ?? "";
      expect(title).toMatch(/not available yet/);
      expect(title).toMatch(/Verify now/);
      // The action the tooltip names is real: it is offered on a control's resources.
      await page.goto("/dashboard/controls/TC-DATA-02");
      await expect(main(page).getByRole("button", { name: /Verify now/ }).first()).toBeEnabled();
    });
  }
});

test.describe("deciding a fix", () => {
  const FIX = {
    id: "6f1e7c3a-0b6d-4c1f-9d55-1a2b3c4d5e6f",
    controlId: "TC-DATA-02",
    action: "seed_fixture_action",
    summary: "FIXTURE: block public blob access",
    state: "REQUESTED",
    outcome: "PENDING",
    requestedBy: "secops@acme.e2e.test",
    requestedAt: new Date(Date.now() - 3600_000).toISOString(),
  };

  /** Serves the fixture queue; `decided` flips it to the state the server would report after a rejection. */
  async function serveQueue(page: Page) {
    const s = { decided: false, listCalls: 0, rejects: [] as string[] };
    await page.route("**/api/remediation", (r: Route) => {
      if (r.request().method() !== "GET") return r.fallback();
      s.listCalls++;
      const row = s.decided ? { ...FIX, state: "REJECTED", outcome: "REJECTED", failureReason: s.rejects[0] } : FIX;
      return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ remediations: [row] }) });
    });
    return s;
  }

  test("reject needs a reason, sends it once, trimmed, and the queue then shows the server's state", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    const s = await serveQueue(page);
    await page.route(`**/api/remediation/${FIX.id}/reject`, async (r) => {
      s.rejects.push(JSON.parse(r.request().postData() ?? "{}").reason);
      await new Promise((res) => setTimeout(res, 300));
      s.decided = true;
      return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: FIX.id, state: "REJECTED" }) });
    });
    await page.goto("/dashboard/remediation");
    await expect(main(page).getByText(FIX.summary)).toBeVisible();

    await main(page).getByRole("button", { name: "Reject", exact: true }).click();
    const confirm = main(page).getByRole("button", { name: "Confirm reject" });
    await expect(confirm).toBeDisabled();
    const input = main(page).getByLabel("Reason for rejecting this fix");
    await input.fill("   ");
    await expect(confirm).toBeDisabled();
    await input.fill("  Outside the change window  ");
    await expect(confirm).toBeEnabled();

    const before = s.listCalls;
    await confirm.dblclick();
    await expect.poll(() => s.listCalls).toBeGreaterThan(before);
    expect(s.rejects).toEqual(["Outside the change window"]);
    await expect(main(page).getByRole("button", { name: "Approve" })).toHaveCount(0);
    await expect(main(page).getByText("Declined or expired")).toBeVisible();
  });

  test("a failed rejection is reported, nothing moves, and the queue is re-read from the server", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    const s = await serveQueue(page);
    await page.route(`**/api/remediation/${FIX.id}/reject`, (r) => r.fulfill(fail(500)));
    await page.goto("/dashboard/remediation");
    await expect(main(page).getByText(FIX.summary)).toBeVisible();

    await main(page).getByRole("button", { name: "Reject", exact: true }).click();
    await main(page).getByLabel("Reason for rejecting this fix").fill("Not needed");
    const before = s.listCalls;
    await main(page).getByRole("button", { name: "Confirm reject" }).click();
    await expect(main(page).getByRole("alert")).toBeVisible();
    await expect.poll(() => s.listCalls).toBeGreaterThan(before);
    await expect(main(page).getByRole("button", { name: "Approve" })).toBeVisible();
    // The typed reason is kept for a retry rather than discarded.
    await expect(main(page).getByLabel("Reason for rejecting this fix")).toHaveValue("Not needed");
  });
});
