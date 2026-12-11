import { test, expect, type APIRequestContext, type Browser, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { NEW_PW } from "../support/env";
import { newClient, login, get, post, enrolMfa, createSettledUser } from "../support/api";
import { psql, tenantId } from "../support/db";
import { signedIn } from "../support/browser";

// LOCAL, disposable stack, SYNTHETIC rows only. Tenant-visible alert delivery status (GET /api/alert-deliveries) and the
// ADMIN-with-MFA "Send again" (POST /api/alert-deliveries/{id}/redrive).
//
// Rows are inserted straight into alert_outbox (migration 042) and respect its CHECKs: event_type 'finding.created',
// idempotency_key 16..128 chars, payload <= 16 KiB, a lease only while in_flight, finished_at exactly for the terminal
// states delivered/failed/uncertain. The alert route's destination is a fake https address carrying a marker that must
// never appear in the browser. Every row has its own route (its own name), which is how a test finds its row.
//
// The redrive needs an administrator WITH MFA, which the standing persona is not, so a dedicated ADMIN is created and
// enrolled for this file (as the revocation specs do).
//
// If the stack's alert worker is running it may pick a redriven row up at once (the fake host cannot be reached), so
// the row's state after a redrive is asserted from the server's own 202 and, only when E2E_ALERT_WORKER_OFF=1, as
// "Queued" in the page; in no case may it read "Delivered".

const A = PERSONAS.adminA.tenant;
const B = PERSONAS.adminB.tenant;
const stamp = Date.now();
const MARKER = `e2e-secret-path-${stamp}`;
const FAKE_URL = `https://hooks.fake-destination.example.test/${MARKER}`;
const WORKER_OFF = process.env.E2E_ALERT_WORKER_OFF === "1";

type Seed = { route: string; name: string; id: string };
const seeds: Record<string, Seed> = {};
let ta = "", tb = "";
let admin: APIRequestContext;       // ADMIN of tenant A with MFA
let adminStorage: Awaited<ReturnType<APIRequestContext["storageState"]>>;

function seedRow(tenant: string, tag: string, status: "delivered" | "failed" | "uncertain", o: { attempts: number; category?: string; httpClass?: string; ageMin: number }): Seed {
  const name = `e2e-ad-${tag}-${stamp}`;
  const route = psql(`insert into alert_routes (tenant_id, name, route_type, min_severity, config, enabled)
    values ('${tenant}','${name}','webhook','LOW','${JSON.stringify({ url: FAKE_URL })}'::jsonb, true) returning id`).split("\n")[0];
  const key = `e2e-ad-${tag}-${randomUUID()}`; // 16..128 chars
  const id = psql(`insert into alert_outbox (tenant_id, route_id, event_type, payload, idempotency_key, status, attempts, next_attempt_at,
      last_error_category, last_http_class, created_at, finished_at)
    values ('${tenant}','${route}','finding.created','{"control_id":"TC-DATA-02","severity":"HIGH"}'::jsonb,'${key}','${status}',${o.attempts}, now(),
      ${o.category ? `'${o.category}'` : "null"}, ${o.httpClass ? `'${o.httpClass}'` : "null"},
      now() - interval '${o.ageMin} minutes', now() - interval '${Math.max(o.ageMin - 1, 0)} minutes') returning id`).split("\n")[0];
  return { route, name, id };
}
const statusOf = (id: string) => psql(`select status from alert_outbox where id='${id}'`);

/** A browser page signed in as the MFA-enrolled tenant-A administrator. */
async function adminPage(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ storageState: adminStorage });
  return ctx.newPage();
}
const main = (p: Page) => p.locator("main").first();
const rowOf = (p: Page, s: Seed) => main(p).locator("tr").filter({ hasText: s.name });

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  ta = tenantId(A);
  tb = tenantId(B);
  seeds.delivered = seedRow(ta, "delivered", "delivered", { attempts: 1, httpClass: "2xx", ageMin: 60 });
  seeds.failed = seedRow(ta, "failed", "failed", { attempts: 5, category: "http_4xx", httpClass: "4xx", ageMin: 50 });
  seeds.failed2 = seedRow(ta, "failed2", "failed", { attempts: 5, category: "dial_failed", ageMin: 45 });
  seeds.uncertain = seedRow(ta, "uncertain", "uncertain", { attempts: 3, category: "timeout", ageMin: 40 });
  seeds.uncertain2 = seedRow(ta, "uncertain2", "uncertain", { attempts: 2, category: "http_5xx", httpClass: "5xx", ageMin: 35 });
  seeds.other = seedRow(tb, "tenantb", "failed", { attempts: 5, category: "http_4xx", httpClass: "4xx", ageMin: 30 });

  const a = await newClient();
  expect((await login(a, PERSONAS.adminA.email, PERSONA_PW)).status).toBe(200);
  const email = `ad.admin.${stamp}@acme.e2e.test`;
  const u = await createSettledUser(a, { name: "Delivery Admin", email, role: "ADMIN", password: NEW_PW });
  const secret = await enrolMfa(u.client);
  admin = await newClient();
  const signed = await login(admin, email, NEW_PW, secret);
  expect(signed.status, JSON.stringify(signed.body)).toBe(200);
  adminStorage = await admin.storageState();
});

test.afterAll(async () => {
  // Deleting the routes cascades to their outbox rows.
  const ids = Object.values(seeds).map((s) => `'${s.route}'`).join(",");
  if (ids) psql(`delete from alert_routes where id in (${ids})`);
});

test("the list shows delivered, failed and uncertain with their own labels, and never a destination", async ({ browser }) => {
  const page = await adminPage(browser);
  await page.goto("/dashboard/alert-deliveries");
  // Default view: only what needs attention.
  await expect(rowOf(page, seeds.failed)).toBeVisible();
  await expect(rowOf(page, seeds.uncertain)).toBeVisible();
  await expect(rowOf(page, seeds.delivered)).toHaveCount(0);

  await main(page).getByRole("button", { name: "All deliveries" }).click();
  await expect(rowOf(page, seeds.delivered)).toBeVisible();
  await expect(rowOf(page, seeds.delivered)).toContainText("Delivered");
  await expect(rowOf(page, seeds.failed)).toContainText("Failed");
  await expect(rowOf(page, seeds.failed)).not.toContainText("Delivered");
  await expect(rowOf(page, seeds.uncertain)).toContainText("Uncertain");
  await expect(rowOf(page, seeds.uncertain)).not.toContainText("Delivered");
  await expect(rowOf(page, seeds.uncertain)).toContainText("may have received");
  await expect(rowOf(page, seeds.failed)).toContainText("Fix the route configuration");

  const text = await page.content();
  expect(text).not.toContain(MARKER);
  expect(text).not.toContain("fake-destination.example.test");
  expect(text).not.toContain(FAKE_URL);
  await page.context().close();
});

test("a delivered alert offers no action; a failed one and an uncertain one do", async ({ browser }) => {
  const page = await adminPage(browser);
  await page.goto("/dashboard/alert-deliveries");
  await main(page).getByRole("button", { name: "All deliveries" }).click();
  await expect(rowOf(page, seeds.delivered)).toBeVisible();
  await expect(rowOf(page, seeds.delivered).getByRole("button", { name: "Send again" })).toHaveCount(0);
  await expect(rowOf(page, seeds.failed).getByRole("button", { name: "Send again" })).toBeVisible();
  await expect(rowOf(page, seeds.uncertain).getByRole("button", { name: "Send again" })).toBeVisible();
  await page.context().close();
});

test("a viewer sees the status and no Send again", async ({ browser }) => {
  const { page, ctx } = await signedIn(browser, "viewerA");
  await page.goto("/dashboard/alert-deliveries");
  await expect(rowOf(page, seeds.failed)).toBeVisible();
  await expect(rowOf(page, seeds.uncertain)).toBeVisible();
  await expect(main(page).getByRole("button", { name: "Send again" })).toHaveCount(0);
  await ctx.close();
});

test("the viewer's own request to send again is refused and changes nothing", async () => {
  const v = await newClient();
  expect((await login(v, PERSONAS.viewerA.email, PERSONA_PW)).status).toBe(200);
  const r = await post(v, `/api/alert-deliveries/${seeds.failed.id}/redrive`, { reason: "viewer tries this", confirmDuplicateRisk: false });
  expect(r.status, JSON.stringify(r.body)).toBe(403);
  expect(statusOf(seeds.failed.id)).toBe("failed");
  expect((await get(v, "/api/alert-deliveries")).status).toBe(200);
});

test("admin sends a failed alert again: the reason is required, the answer is Queued, never Delivered", async ({ browser }) => {
  const page = await adminPage(browser);
  await page.goto("/dashboard/alert-deliveries");
  await rowOf(page, seeds.failed).getByRole("button", { name: "Send again" }).click();
  const form = main(page).getByRole("group", { name: /Send again:/ });
  const submit = form.getByRole("button", { name: "Confirm send again" });
  await expect(submit).toBeDisabled();
  // A failed alert is not a duplicate risk: no warning and no checkbox.
  await expect(form.getByRole("checkbox")).toHaveCount(0);
  const reason = form.getByLabel("Reason for sending this alert again");
  await reason.fill("too short");
  await expect(submit).toBeDisabled();
  await reason.fill("Destination fixed, resend please");
  await expect(submit).toBeEnabled();

  const resp = page.waitForResponse((r) => r.url().includes(`/api/alert-deliveries/${seeds.failed.id}/redrive`) && r.request().method() === "POST");
  await submit.click();
  const r = await resp;
  expect(r.status()).toBe(202);
  const body = await r.json();
  expect(body).toMatchObject({ id: seeds.failed.id, queued: true, previousStatus: "failed", status: "pending" });

  await expect(main(page).getByText(/Queued for redelivery/)).toBeVisible();

  await main(page).getByRole("button", { name: "All deliveries" }).click();
  await expect(rowOf(page, seeds.failed)).toBeVisible();
  await expect(rowOf(page, seeds.failed)).not.toContainText("Delivered");
  if (WORKER_OFF) {
    await expect(rowOf(page, seeds.failed).getByText("Queued", { exact: true })).toBeVisible();
    expect(statusOf(seeds.failed.id)).toBe("pending");
  }
  await page.context().close();
});

test("double-clicking the confirm button sends one request", async ({ browser }) => {
  const page = await adminPage(browser);
  let posts = 0;
  await page.route(`**/api/alert-deliveries/${seeds.failed2.id}/redrive`, async (route) => {
    posts++;
    await new Promise((res) => setTimeout(res, 400));
    await route.continue();
  });
  await page.goto("/dashboard/alert-deliveries");
  await rowOf(page, seeds.failed2).getByRole("button", { name: "Send again" }).click();
  const form = main(page).getByRole("group", { name: /Send again:/ });
  await form.getByLabel("Reason for sending this alert again").fill("Resending after the destination came back");
  await form.getByRole("button", { name: "Confirm send again" }).dblclick();
  await expect(main(page).getByText(/Queued for redelivery/)).toBeVisible();
  expect(posts).toBe(1);
  await page.context().close();
});

test("an uncertain alert warns about a duplicate and needs the checkbox before it can be sent", async ({ browser }) => {
  const page = await adminPage(browser);
  await page.goto("/dashboard/alert-deliveries");
  await rowOf(page, seeds.uncertain).getByRole("button", { name: "Send again" }).click();
  const form = main(page).getByRole("group", { name: /Send again:/ });
  await expect(form).toContainText("may send a duplicate");
  await expect(form).toContainText("may already have reached the destination");
  const submit = form.getByRole("button", { name: "Confirm send again" });
  await form.getByLabel("Reason for sending this alert again").fill("Checked the destination, nothing arrived");
  await expect(submit).toBeDisabled();
  const box = form.getByRole("checkbox", { name: "I understand this may send a duplicate" });
  await box.check();
  await expect(submit).toBeEnabled();
  await box.uncheck();
  await expect(submit).toBeDisabled();
  await box.check();

  const resp = page.waitForResponse((r) => r.url().includes(`/api/alert-deliveries/${seeds.uncertain.id}/redrive`) && r.request().method() === "POST");
  await submit.click();
  const r = await resp;
  expect(r.status()).toBe(202);
  expect((await r.json()).previousStatus).toBe("uncertain");
  await expect(main(page).getByText(/Queued for redelivery/)).toBeVisible();
  await page.context().close();
});

test("the server refuses an uncertain redrive without the duplicate confirmation, and a delivered one outright", async () => {
  // The earlier tests spent this admin's redrive budget (burst 5, then one per 6 s; a 429 is the limiter working).
  // This test and the next make 4 limited calls, so wait for 4 tokens rather than loosening the limit.
  await new Promise((r) => setTimeout(r, 26_000));
  const noConfirm = await post(admin, `/api/alert-deliveries/${seeds.uncertain2.id}/redrive`, { reason: "Trying without confirming", confirmDuplicateRisk: false });
  expect(noConfirm.status, JSON.stringify(noConfirm.body)).toBe(409);
  expect(noConfirm.body.error).toBe("duplicate_risk_confirmation_required");
  expect(statusOf(seeds.uncertain2.id)).toBe("uncertain");

  const missing = await post(admin, `/api/alert-deliveries/${seeds.uncertain2.id}/redrive`, { reason: "Trying with the flag absent" });
  expect(missing.status).toBe(409);
  expect(statusOf(seeds.uncertain2.id)).toBe("uncertain");

  const noReason = await post(admin, `/api/alert-deliveries/${seeds.uncertain2.id}/redrive`, { reason: "short", confirmDuplicateRisk: true });
  expect(noReason.status, JSON.stringify(noReason.body)).toBe(400);
  expect(statusOf(seeds.uncertain2.id)).toBe("uncertain");

  const delivered = await post(admin, `/api/alert-deliveries/${seeds.delivered.id}/redrive`, { reason: "Delivered alerts cannot be redriven", confirmDuplicateRisk: true });
  expect(delivered.status, JSON.stringify(delivered.body)).toBe(409);
  expect(delivered.body).toMatchObject({ error: "not_redrivable", status: "delivered" });
  expect(statusOf(seeds.delivered.id)).toBe("delivered");
});

test("tenant B's delivery is invisible to A and A cannot redrive it", async ({ browser }) => {
  const list = await get(admin, "/api/alert-deliveries?limit=100");
  expect(list.status).toBe(200);
  expect(JSON.stringify(list.body)).not.toContain(seeds.other.name);
  expect(JSON.stringify(list.body)).not.toContain(seeds.other.id);

  const r = await post(admin, `/api/alert-deliveries/${seeds.other.id}/redrive`, { reason: "Reaching across tenants", confirmDuplicateRisk: true });
  expect(r.status, JSON.stringify(r.body)).toBe(404);
  expect(statusOf(seeds.other.id)).toBe("failed");

  const page = await adminPage(browser);
  await page.goto("/dashboard/alert-deliveries");
  await expect(rowOf(page, seeds.uncertain2)).toBeVisible();
  await expect(main(page)).not.toContainText(seeds.other.name);
  await page.context().close();
  void tb;
});

test("a refused redrive keeps the form and its reason, and says why", async ({ browser }) => {
  const page = await adminPage(browser);
  await page.route(`**/api/alert-deliveries/${seeds.uncertain2.id}/redrive`, (r) =>
    r.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "not_redrivable", status: "in_flight" }) }),
  );
  await page.goto("/dashboard/alert-deliveries");
  await rowOf(page, seeds.uncertain2).getByRole("button", { name: "Send again" }).click();
  const form = main(page).getByRole("group", { name: /Send again:/ });
  await form.getByLabel("Reason for sending this alert again").fill("Keep this reason after a refusal");
  await form.getByRole("checkbox").check();
  await form.getByRole("button", { name: "Confirm send again" }).click();
  await expect(form.getByRole("alert")).toContainText("cannot be sent again");
  await expect(form.getByLabel("Reason for sending this alert again")).toHaveValue("Keep this reason after a refusal");
  await expect(main(page).getByText(/Queued for redelivery/)).toHaveCount(0);
  await page.context().close();
});
