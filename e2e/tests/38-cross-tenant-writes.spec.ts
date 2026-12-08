import { test, expect, type APIRequestContext, type APIResponse } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { newClient, login } from "../support/api";
import { psql, tenantId } from "../support/db";
import { seedHistory } from "../support/seed";
import { goClient } from "../support/go";
import { mintJit } from "../support/jit";

// Tenant B (Globex) must not be able to WRITE to tenant A's (Acme) cloud accounts, alert routes, reports or verification
// runs, even knowing their ids. LOCAL, disposable stack, synthetic rows only.
//
// A refusal only counts when the route demonstrably exists: every attack below is paired with the SAME operation
// succeeding for the owning tenant on the same object, and refusals must be JSON answers from the application (a framework
// HTML 404 for a URL that does not exist would prove nothing). The BFF has no per-account route for cloud accounts
// (only create/list and /test), so account edits and deletes are attacked at the Go API, the real enforcement point.
const A = PERSONAS.adminA.tenant, B = PERSONAS.adminB.tenant;
const stamp = Date.now();
const REFUSED = [403, 404];
const tokenOf = (p: typeof PERSONAS.adminA) =>
  mintJit({ sub: p.email, tenant: p.tenant, role: p.role, mfa: p.role === "ADMIN" || p.role === "SECOPS" });
const resId = (urn: string) => "res-" + createHash("sha256").update(urn).digest("hex").slice(0, 12); // controls_read_api.go safeResourceRef
const isJson = (r: APIResponse) => (r.headers()["content-type"] ?? "").includes("json");

let a: APIRequestContext, b: APIRequestContext, goA: APIRequestContext, goB: APIRequestContext;
let ta = "", tb = "", routeId = "";

function insertAccount(tag: string): string {
  return psql(`insert into cloud_credentials (tenant_id, provider, label, credentials, enabled, next_scan_at, account_ref)
               values ('${ta}','azure','e2e-xt-${tag}-${stamp}','{}'::jsonb,false, now() + interval '10 years','e2e-xt-${tag}-${stamp}') returning id`).split("\n")[0];
}
const accountExists = (id: string) => psql(`select count(*) from cloud_credentials where id='${id}'`) === "1";
const auditCount = (action: string, like: string) =>
  Number(psql(`select count(*) from audit_logs where action='${action}' and (resource ilike '%${like}%' or metadata::text ilike '%${like}%')`));

async function refused(r: APIResponse, what: string) {
  const body = (await r.text()).slice(0, 100);
  expect(REFUSED, `${what} -> ${r.status()} ${body}`).toContain(r.status());
  expect(isJson(r), `${what}: the refusal must be an application JSON answer, not an HTML 404 for a missing URL (${r.headers()["content-type"]})`).toBe(true);
}

test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  seedHistory(A);
  ta = tenantId(A); tb = tenantId(B);
  a = await newClient(); b = await newClient();
  expect((await login(a, PERSONAS.adminA.email, PERSONA_PW)).status).toBe(200);
  expect((await login(b, PERSONAS.adminB.email, PERSONA_PW)).status).toBe(200);
  goA = await goClient(tokenOf(PERSONAS.adminA));
  goB = await goClient(tokenOf(PERSONAS.adminB));
});
test.afterAll(async () => {
  if (routeId) await a.delete(`/api/alert-routes/${routeId}`);
  psql(`delete from cloud_credentials where label like 'e2e-xt-%-${stamp}'`);
});

test("cloud accounts (Go API): B cannot change, test or delete A's account; the owner can do the same", async () => {
  const id = insertAccount("acct");
  const col = "scan_interval_hours"; // recheck_interval.go: PATCH /api/credentials/{id} sets this column
  const read = () => psql(`select ${col}::text from cloud_credentials where id='${id}'`);

  // Owner control: the same PATCH succeeds for the owning tenant and changes the row.
  const before = read();
  const want = before === "12" ? 24 : 12;
  const own = await goA.patch(`/api/credentials/${id}`, { data: { recheck_interval_hours: want } });
  expect(own.status(), `owner PATCH: ${(await own.text()).slice(0, 100)}`).toBeLessThan(300);
  const afterOwner = read();
  expect(afterOwner, "the owner's change took effect").toBe(String(want));

  // Attacks from tenant B, on the same id.
  await refused(await goB.patch(`/api/credentials/${id}`, { data: { recheck_interval_hours: 168 } }), "B PATCH A's account");
  await refused(await goB.delete(`/api/credentials/${id}`), "B DELETE A's account");
  await refused(await goB.post(`/api/credentials/test/${id}`, { data: {} }), "B test A's account (Go)");
  await refused(await b.post(`/api/credentials/test/${id}`, { data: {} }), "B test A's account (BFF route that exists)");
  expect(accountExists(id), "the account is still there").toBe(true);
  expect(read(), "and unchanged by B").toBe(afterOwner);
  expect(psql(`select tenant_id from cloud_credentials where id='${id}'`), "and still A's").toBe(ta);

  // Owner control for delete, and its audit row.
  const del = await goA.delete(`/api/credentials/${id}`);
  expect(del.status(), `owner DELETE: ${(await del.text()).slice(0, 100)}`).toBeLessThan(300);
  expect(accountExists(id), "deleted by its owner").toBe(false);
  expect(auditCount("credential_deleted", id), "credential_deleted audit row").toBeGreaterThan(0);
});

test("alert routes (BFF): B cannot read, toggle or delete A's route; the owner can toggle and delete it", async () => {
  const mk = await a.post("/api/alert-routes", { data: { name: `e2e-xt-${stamp}`, route_type: "webhook", min_severity: "high", config: { url: "https://hooks.example.com/hook" } } });
  expect(mk.status(), `A creates a route: ${(await mk.text()).slice(0, 120)}`).toBeLessThan(300);
  routeId = (await mk.json()).id as string;
  expect(routeId).toBeTruthy();
  const q = `select enabled::text from alert_routes where id='${routeId}'`;
  expect(JSON.stringify(await (await b.get("/api/alert-routes")).json()), "B's list").not.toContain(`e2e-xt-${stamp}`);

  const own = await a.patch(`/api/alert-routes/${routeId}`, { data: { enabled: false } });
  expect(own.status(), `owner PATCH: ${(await own.text()).slice(0, 100)}`).toBeLessThan(300);
  expect(psql(q), "the owner's toggle took effect").toBe("false");

  await refused(await b.patch(`/api/alert-routes/${routeId}`, { data: { enabled: true } }), "B PATCH A's route");
  await refused(await b.delete(`/api/alert-routes/${routeId}`), "B DELETE A's route");
  expect(psql(q), "unchanged by B").toBe("false");
  expect(psql(`select tenant_id from alert_routes where id='${routeId}'`)).toBe(ta);

  expect((await a.delete(`/api/alert-routes/${routeId}`)).status(), "owner DELETE").toBeLessThan(300);
  expect(psql(`select count(*) from alert_routes where id='${routeId}'`), "deleted by its owner").toBe("0");
  routeId = "";
});

test("reports: B cannot create a report in A, nor download A's report; A can", async () => {
  const start = psql(`select to_char(date_trunc('month', now() - interval '1 month') at time zone 'utc','YYYY-MM-DD"T"HH24:MI:SS"Z"')`);
  const end = psql(`select to_char(date_trunc('month', now()) at time zone 'utc','YYYY-MM-DD"T"HH24:MI:SS"Z"')`);
  const body = { data: { kind: "MONTHLY_ASSURANCE", periodStart: start, periodEnd: end } };
  // A has seeded history, so A can generate one (idempotent per period); B has none and must have nothing to report.
  const ga = await a.post("/api/reports", body);
  expect([200, 201, 409], `A generates (409 = already generated for the period): ${(await ga.text()).slice(0, 120)}`).toContain(ga.status());
  const aReport = psql(`select id from reports where tenant_id='${ta}' order by generated_at desc limit 1`);
  expect(aReport, "A's report").toBeTruthy();
  const nA = psql(`select count(*) from reports where tenant_id='${ta}'`), nB = psql(`select count(*) from reports where tenant_id='${tb}'`);
  const gb = await b.post("/api/reports", body);
  expect([422, 400], `B has no verification history: ${gb.status()} ${(await gb.text()).slice(0, 100)}`).toContain(gb.status());
  expect(psql(`select count(*) from reports where tenant_id='${ta}'`), "A's report count unchanged").toBe(nA);
  expect(psql(`select count(*) from reports where tenant_id='${tb}'`), "nothing created for B either").toBe(nB);
  expect((await a.get(`/api/reports/${aReport}/download?format=json`)).status(), "owner control: A downloads it").toBe(200);
  await refused(await b.get(`/api/reports/${aReport}/download?format=json`), "B downloads A's report");
});

test("controls: B's Verify now naming A's resource is refused; the owner's identical request is not (positive control)", async () => {
  // Fixture shaped the way the product stores data: the resolver finds the credential by cloud_credentials.account_ref and
  // matches control_results.cloud_account_id to it. (The shared seed keys results by the credential UUID instead, so its
  // resources can never be verified; they are not used here.)
  const ref = `e2e-xt-verify-${stamp}`;
  const urn = `urn:xt:azure/storage/${stamp}`;
  const runId = randomUUID();
  const runs = (t: string) => psql(`select coalesce(string_agg(id::text, ','), '') from verification_runs where tenant_id='${t}'`).split(",").filter(Boolean);
  const credId = psql(`insert into cloud_credentials (tenant_id, provider, label, credentials, enabled, next_scan_at, account_ref)
                       values ('${ta}','azure','e2e-xt-verify-${stamp}','{}'::jsonb,false, now() + interval '10 years','${ref}') returning id`).split("\n")[0];
  psql(`insert into verification_runs (id, tenant_id, trigger, state, cloud_account_id, started_at, finished_at, failure_reason)
        values ('${runId}','${ta}','MANUAL','VERIFIED','${ref}', now() - interval '2 hours', now() - interval '119 minutes', null)`);
  psql(`insert into control_results (tenant_id, control_id, run_id, cloud_account_id, region, resource_urn, resource_type, status, not_assessed_reason, previous_status, evaluated_at)
        values ('${ta}','TC-DATA-02','${runId}','${ref}','eastasia','${urn}','azure_storage_account','FAIL',null,null, now() - interval '2 hours')`);
  const beforeA = runs(ta), beforeB = runs(tb);

  try {
    const list = JSON.stringify(await (await a.get("/api/controls/TC-DATA-02/results")).json());
    expect(list, "A's results contain the fixture resource id the product hands out").toContain(resId(urn));

    // Owner control: past the tenant lookup. The credential holds no usable secret, so the verifier fails early (502)
    // or records a failed run; either way no real cloud is contacted.
    const own = await a.post(`/api/controls/TC-DATA-02/verify?resource=${resId(urn)}`, { data: {} });
    const ownText = await own.text();
    expect([200, 502], `owner verify -> ${own.status()} ${ownText.slice(0, 140)}`).toContain(own.status());
    expect(ownText, "the owner is not told the resource does not exist").not.toMatch(/resource_not_found/);

    // Attack: the same request from tenant B.
    const r = await b.post(`/api/controls/TC-DATA-02/verify?resource=${resId(urn)}`, { data: {} });
    await refused(r, "B verifies A's resource");
    expect(await r.text(), "with the not-found answer").toMatch(/resource_not_found/);
    expect(runs(tb), "B has no new run").toEqual(beforeB);
  } finally {
    // Remove the fixture and anything the owner request created, so later specs see the seeded data they expect.
    for (const id of runs(ta).filter((x) => !beforeA.includes(x))) {
      psql(`delete from control_results where run_id='${id}'`);
      psql(`delete from verification_runs where id='${id}'`);
    }
    psql(`delete from control_results where run_id='${runId}'`);
    psql(`delete from verification_runs where id='${runId}'`);
    psql(`delete from cloud_credentials where id='${credId}'`);
  }
});
