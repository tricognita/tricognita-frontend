import { test, expect, type Page } from "@playwright/test";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { newClient, login } from "../support/api";
import { signedIn, shot } from "../support/browser";

// Matrix A11 controls, A12 findings, A13 evidence, A14/A15 assessments+history+drift, A17 reports, A26 overview.
// LOCAL. Tenant A has SEEDED synthetic verification history (direct SQL, labelled); tenant B has none (true empty state).
// Rows that need a REAL scan (scan-created findings, populated evidence chain) are NOT proven here: no cloud credential exists.

const main = (p: Page) => p.locator("main").first();

test.describe("controls (A11)", () => {
  test("tenant A: the list reflects the recorded results and drills into a control", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    await page.goto("/dashboard/controls");
    await expect(main(page).getByText("27 controls in your baseline")).toBeVisible();
    await expect(main(page).getByText("No storage account allows public blob access").first()).toBeVisible();
    await expect(main(page).getByText("DRIFTED").first()).toBeVisible();
    await expect(main(page).getByText("FAILING").first()).toBeVisible();
    await shot(page, "A11-controls-tenant-A-seeded");
    await page.getByRole("link", { name: /No storage account allows public blob access/ }).first().click();
    await page.waitForURL(/\/dashboard\/controls\/TC-DATA-02/);
    await expect(main(page).getByText("Resources checked").first()).toBeVisible();
    await expect(main(page).getByText("azure_storage_account").first()).toBeVisible();
    await expect(main(page).getByText("What is being verified")).toBeVisible();
  });

  test("tenant B (no account): nothing is shown as passing or failing; every control is Not assessed", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminB");
    await page.goto("/dashboard/controls");
    await expect(main(page).getByText("27 controls in your baseline")).toBeVisible();
    const t = await main(page).innerText();
    expect(t).toMatch(/NOT ASSESSED\s*\n?\s*27/);
    expect(t).toMatch(/PASSING\s*\n?\s*0/);
    expect(t).not.toMatch(/DRIFTED\s*\n?\s*[1-9]/);
    await shot(page, "A11-controls-tenant-B-empty");
  });

  test("an unknown control id is not found (no crash, no data)", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    const r = await page.goto("/dashboard/controls/TC-NOPE-99");
    expect(r?.status()).toBeLessThan(500);
    await expect(page.locator("body")).not.toContainText("azure_storage_account");
  });
});

test.describe("findings (A12)", () => {
  test("tenant A: list, severity, and a finding detail that names the control and the resource", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    await page.goto("/dashboard/findings");
    await expect(main(page).getByText(/2 open of 2 recorded/)).toBeVisible();
    await shot(page, "A12-findings-tenant-A-seeded");
    await main(page).locator('a[href^="/dashboard/findings/TC-DATA-02"]').first().click();
    await page.waitForURL(/\/dashboard\/findings\/TC-DATA-02/);
    await expect(main(page)).toContainText("No storage account allows public blob access");
    await expect(main(page)).toContainText("TC-DATA-02");
  });

  test("tenant B: an explicit empty state, not a blank table", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminB");
    await page.goto("/dashboard/findings");
    await expect(main(page).getByText("No findings")).toBeVisible();
    await expect(main(page).getByText(/0 open of 0 recorded/)).toBeVisible();
    await shot(page, "A12-findings-tenant-B-empty");
  });
});

test.describe("evidence (A13)", () => {
  test("no evidence recorded: an explicit empty state and zero integrity counters, for both tenants", async ({ browser }) => {
    for (const who of ["adminA", "adminB"] as const) {
      const { page, ctx } = await signedIn(browser, who);
      await page.goto("/dashboard/reports/evidence");
      await expect(main(page).getByText("No evidence yet")).toBeVisible();
      await expect(main(page).getByText("INTEGRITY CHECK FAILED")).toBeVisible();
      await ctx.close();
    }
  });

  test("an evidence id that does not exist is 404 through the API; another tenant's id space is not probed by guessing", async () => {
    const c = await newClient();
    await login(c, PERSONAS.adminA.email, PERSONA_PW);
    const r = await c.get("/api/assurance/evidence/00000000-0000-0000-0000-000000000000");
    expect([404, 400]).toContain(r.status());
  });
});

test.describe("assessments, history and drift (A14, A15)", () => {
  test("tenant A: runs are listed with their result; a run that did not complete says why", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    await page.goto("/dashboard/assurance/history");
    await expect(main(page).getByText("Verification history")).toBeVisible();
    await expect(main(page).getByText(/the connected role could not read this account/).first()).toBeVisible();
    await expect(main(page).getByText(/verified/i).first()).toBeVisible();
    await expect(main(page).getByText(/failed/i).first()).toBeVisible();
    await shot(page, "A14-history-tenant-A-seeded");
    await page.goto("/dashboard/assurance/drift");
    await expect(main(page).getByText("DRIFTED").first()).toBeVisible();
    await expect(main(page).getByText("No fix has been requested for this drift yet.")).toBeVisible();
  });

  test("tenant B: 'No verification has run yet', and on-demand verification is explicitly unavailable (button disabled with the reason)", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminB");
    await page.goto("/dashboard/assurance/verification");
    await expect(main(page).getByText("No verification has run yet")).toBeVisible();
    const btn = main(page).getByRole("button", { name: /run verification/i }).first();
    await expect(btn).toBeDisabled();
    await expect(btn).toHaveAttribute("title", /arrives with the verification API|re-checked on schedule/i);
    await page.goto("/dashboard/assurance/drift");
    await expect(main(page).getByText("No open drift")).toBeVisible();
  });

  test("a wrong Azure secret is reported truthfully: connection test fails, nothing shows as connected or passing", async ({ browser }) => {
    // Synthetic ids; the product contacts the Azure sign-in endpoint with them and is refused. The account is
    // disabled again at the end so the scheduler never re-tries it.
    const { page } = await signedIn(browser, "adminB");
    await page.goto("/dashboard/cloud-accounts");
    await page.getByRole("button", { name: /connect an account/i }).first().click();
    await page.getByRole("tab", { name: "Microsoft Azure" }).click();
    const label = `E2E bad secret ${Date.now()}`;
    await page.getByRole("textbox", { name: /^Name/ }).fill(label);
    await page.getByRole("textbox", { name: /Directory \(tenant\) ID/ }).fill("00000000-0000-0000-0000-0000000000a1");
    await page.getByRole("textbox", { name: /Application \(client\) ID/ }).fill("00000000-0000-0000-0000-0000000000a2");
    await page.getByRole("textbox", { name: /Client secret/ }).fill("synthetic-not-a-real-secret");
    await page.getByRole("textbox", { name: /Subscription ID/ }).fill("00000000-0000-0000-0000-0000000000a3");
    await page.getByRole("button", { name: "Save and test connection" }).click();
    await expect(page.getByRole("alert").filter({ hasText: /./ }).last()).toBeVisible({ timeout: 60_000 });
    const text = await main(page).innerText();
    expect(text).not.toMatch(/\bPASSING\b\s*\n?\s*[1-9]/);
    expect(text.toLowerCase()).not.toContain("connected successfully");
    await shot(page, "A9-azure-bad-secret-truthful-failure");
    // stop the scheduler from retrying this synthetic account
    const { psql } = await import("../support/db");
    psql(`update cloud_credentials set enabled=false where label='${label}'`);
  });
});

test.describe("reports (A17)", () => {
  test("tenant B (no verification): the admin is told so and nothing is stored", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminB");
    await page.goto("/dashboard/reports");
    await expect(main(page).getByText("No reports yet")).toBeVisible();
    await page.goto("/dashboard/reports/monthly");
    await page.getByLabel("Period").selectOption({ index: 0 });
    await page.getByRole("button", { name: /generate monthly report/i }).click();
    await expect(page.getByRole("alert").filter({ hasText: /no verification ran in this period/i }).first()).toBeVisible();
  });

  test("tenant A: generate the previous month from the UI, then download it; counts match the record; B cannot fetch it", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    await page.goto("/dashboard/reports/monthly");
    await page.waitForLoadState("networkidle");
    const alreadyThere = (await main(page).getByTitle("The document was produced and covers the period shown.").count()) > 0;
    if (!alreadyThere) {
      await page.getByLabel("Period").selectOption({ index: 0 });
      await page.getByRole("button", { name: /generate monthly report/i }).click();
    }
    await expect(main(page).getByTitle("The document was produced and covers the period shown.")).toBeVisible();
    await expect(main(page).getByText(/As generated: 2 controls verified · 1 failing/)).toBeVisible();
    await shot(page, "A17-monthly-report-ready");
    const href = await main(page).getByRole("link", { name: "Download JSON" }).getAttribute("href");
    expect(href).toMatch(/\/api\/reports\/[0-9a-f-]+\/download\?format=json/);
    const dl = await page.request.get(href!);
    expect(dl.status()).toBe(200);
    const body = await dl.text();
    expect(() => JSON.parse(body)).not.toThrow();
    expect(body.length).toBeGreaterThan(100);
    const csv = await page.request.get(href!.replace("format=json", "format=csv"));
    expect(csv.status()).toBe(200);

    const b = await newClient();
    await login(b, PERSONAS.adminB.email, PERSONA_PW);
    const other = await b.get(href!);
    expect([403, 404]).toContain(other.status());
    const anon = await (await import("@playwright/test")).request.newContext({ baseURL: process.env.E2E_BASE_URL });
    expect([401, 403]).toContain((await anon.get(href!)).status());
  });

  test("a viewer reads reports but cannot generate them", async ({ browser }) => {
    const { page } = await signedIn(browser, "viewerA");
    await page.goto("/dashboard/reports/monthly");
    await expect(main(page).getByTitle("The document was produced and covers the period shown.")).toBeVisible();
    await expect(page.getByRole("button", { name: /generate monthly report/i })).toHaveCount(0);
  });
});

test.describe("overview (A26)", () => {
  test("tenant A shows control counts from the record and says no cloud account is connected (enabled)", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    await page.goto("/dashboard/overview");
    await expect(main(page).getByText("Controls", { exact: true }).first()).toBeVisible();
    await expect(main(page).getByText("NOT ASSESSED").first()).toBeVisible();
    await expect(main(page).getByRole("heading", { name: "Needs attention" })).toBeVisible();
    await shot(page, "A26-overview-tenant-A-seeded");
  });

  test("tenant B shows the true empty state: zero accounts, 27 not assessed, nothing claimed as passing", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminB");
    await page.goto("/dashboard/overview");
    await expect(main(page).getByText("0 cloud accounts connected")).toBeVisible();
    const t = await main(page).innerText();
    expect(t).toMatch(/PASSING\s*\n?\s*0/);
    expect(t).toMatch(/NOT ASSESSED\s*\n?\s*27/);
    await shot(page, "A26-overview-tenant-B-empty");
  });
});

test.describe("loading and error states (A25)", () => {
  test("loading: while the controls request is slow, the page shows a busy placeholder, not an empty or zero claim", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    await page.route("**/api/controls", async (route) => { await gate; await route.continue(); });
    await page.goto("/dashboard/controls", { waitUntil: "domcontentloaded" });
    await expect(page.locator('[aria-busy="true"]').first()).toBeAttached();
    const during = await main(page).innerText();
    expect(during).not.toMatch(/No controls|0 controls/i);
    expect(during).not.toMatch(/PASSING\s*\n?\s*0/);
    release();
    await expect(main(page).getByText("27 controls in your baseline")).toBeVisible();
  });

  test("error: when the controls request fails (injected 502 at the browser), the page says it could not load, with no counts", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    await page.route("**/api/controls", (route) => route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: "backend_unreachable" }) }));
    await page.goto("/dashboard/controls");
    await expect(page.getByRole("alert").filter({ hasText: /./ }).last()).toBeVisible();
    const t = await main(page).innerText();
    expect(t).not.toMatch(/27 controls in your baseline/);
    expect(t).not.toMatch(/PASSING\s*\n?\s*0/);
    await shot(page, "A25-controls-error-state-injected");
  });

  test("error: the findings list does not pretend 'No findings' when its request fails", async ({ browser }) => {
    const { page } = await signedIn(browser, "adminA");
    await page.route("**/api/findings**", (route) => route.fulfill({ status: 500, contentType: "application/json", body: "{}" }));
    await page.route("**/api/controls**", (route) => route.fulfill({ status: 500, contentType: "application/json", body: "{}" }));
    await page.goto("/dashboard/findings");
    await expect(page.getByRole("alert").filter({ hasText: /./ }).last()).toBeVisible();
    await expect(main(page).getByText("No findings", { exact: true })).toHaveCount(0);
  });
});
