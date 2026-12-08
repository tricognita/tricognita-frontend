import { randomUUID } from "node:crypto";
import { psql, tenantId } from "./db";

/** SEEDED SYNTHETIC verification history for one tenant (direct SQL into the disposable local DB).
 *  This is NOT a real cloud scan: rows that depend on it are reported as "LOCAL, SEEDED". Idempotent. */
export function seedHistory(slug: string) {
  const t = tenantId(slug);
  if (psql(`select count(*) from control_results where tenant_id='${t}' and resource_urn like 'urn:seed:%'`) !== "0") return seedPreviousMonth(t);
  const acct = randomUUID();
  psql(`insert into cloud_credentials (id, tenant_id, provider, label, credentials, enabled, next_scan_at, account_ref)
        values ('${acct}','${t}','azure','Seeded synthetic account','{}'::jsonb,false, now() + interval '10 years','seed-acct')`);
  const r1 = randomUUID(), r2 = randomUUID(), r3 = randomUUID();
  const ago = (h: number) => `now() - interval '${h} hours'`;
  psql(`insert into verification_runs (id, tenant_id, trigger, state, cloud_account_id, started_at, finished_at, failure_reason) values
    ('${r1}','${t}','MANUAL','VERIFIED','${acct}',${ago(50)},${ago(49)},null),
    ('${r2}','${t}','SCHEDULED','VERIFIED','${acct}',${ago(26)},${ago(25)},null),
    ('${r3}','${t}','MANUAL','FAILED','${acct}',${ago(3)},${ago(2)},'the connected role could not read this account');
  insert into control_results (tenant_id, control_id, run_id, cloud_account_id, region, resource_urn, resource_type, status, not_assessed_reason, previous_status, evaluated_at) values
    ('${t}','TC-DATA-02','${r1}','${acct}','eastasia','urn:seed:storage/a','azure_storage_account','PASS',null,null,${ago(50)}),
    ('${t}','TC-LOG-01','${r1}','${acct}','eastasia','urn:seed:sub/log','azure_subscription','PASS',null,null,${ago(50)}),
    ('${t}','TC-IAM-01','${r1}','${acct}','eastasia','urn:seed:sub/iam','azure_subscription','NOT_ASSESSED','NO_PERMISSION',null,${ago(50)}),
    ('${t}','TC-DATA-02','${r2}','${acct}','eastasia','urn:seed:storage/a','azure_storage_account','DRIFTED',null,'PASS',${ago(26)}),
    ('${t}','TC-DATA-02','${r2}','${acct}','eastasia','urn:seed:storage/b','azure_storage_account','FAIL',null,null,${ago(26)});`);
  seedPreviousMonth(t);
}

/** One verified run inside the previous (finished) calendar month, so a monthly report can be generated. */
function seedPreviousMonth(t: string) {
  if (psql(`select count(*) from verification_runs where tenant_id='${t}' and started_at >= date_trunc('month', now() - interval '1 month') and started_at < date_trunc('month', now()) and state='VERIFIED'`) !== "0") return;
  const acct = psql(`select id from cloud_credentials where tenant_id='${t}' and label='Seeded synthetic account'`);
  const r = randomUUID();
  const d = `(date_trunc('month', now() - interval '1 month') + interval '4 days 9 hours')`;
  psql(`insert into verification_runs (id, tenant_id, trigger, state, cloud_account_id, started_at, finished_at, failure_reason) values
    ('${r}','${t}','MANUAL','VERIFIED','${acct}',${d},${d} + interval '1 hour',null);
  insert into control_results (tenant_id, control_id, run_id, cloud_account_id, region, resource_urn, resource_type, status, not_assessed_reason, previous_status, evaluated_at) values
    ('${t}','TC-DATA-02','${r}','${acct}','eastasia','urn:seed:storage/a','azure_storage_account','PASS',null,null,${d}),
    ('${t}','TC-LOG-01','${r}','${acct}','eastasia','urn:seed:sub/log','azure_subscription','FAIL',null,null,${d});`);
}
