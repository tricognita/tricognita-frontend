import test from "node:test";
import assert from "node:assert/strict";
import {
  VERDICTS,
  VERDICT_DISPLAY,
  adaptCoverage,
  adaptEngines,
  adaptResult,
  adaptScan,
  adaptScanPage,
  checkCreateBody,
  checkIdempotencyKey,
  checkResultsQuery,
  controlHref,
  describeResult,
  exportScan,
  fetchScans,
  guardCsv,
  isCleanPass,
  resultUnitsNote,
  isScansNotEnabled,
  parseCsv,
  pollScan,
  primaryId,
  reasonText,
  startScan,
  summaryRows,
  type Scan,
} from "./scans";
import { ApiError } from "./client";

// Synthetic data only.
const realFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = realFetch;
});
const SCAN_ID = "0b9d2c5e-6f43-4b8a-9d10-7a1f3e2c4b55";
const ACCOUNT = "11111111-2222-3333-4444-555555555555";

const RESULT = {
  engine: "prowler",
  engine_version: "5.54.0",
  engine_check_id: "storage_ensure_minimum_tls_version_12",
  rule_id: "TR-azure-storage-min-tls",
  tricognita_control: "TC-DATA-02",
  provider: "azure",
  service: "storage",
  severity: "high",
  verdict: "FAIL",
  reason: null,
  muted_status: null,
  resource: { uid: "/subscriptions/x/sa1", name: "sa1", type: "storage_account", region: "westeurope", account_id: "sub-1" },
  title: "Storage account minimum TLS 1.2",
  remediation: { text: "Set minimum TLS to 1.2", url: "https://learn.example.invalid/tls" },
  frameworks: ["CIS-3.0:3.15"],
  observed_at: "2026-12-05T10:00:00Z",
};

// ── mapping ─────────────────────────────────────────────────────────────────

test("a tricognita.result/v1 row is mapped field for field", () => {
  const r = adaptResult(RESULT);
  assert.ok(r);
  assert.equal(r.engine, "prowler");
  assert.equal(r.engineVersion, "5.54.0");
  assert.equal(r.engineCheckId, "storage_ensure_minimum_tls_version_12");
  assert.equal(r.ruleId, "TR-azure-storage-min-tls");
  assert.equal(r.tricognitaControl, "TC-DATA-02");
  assert.equal(r.verdict, "FAIL");
  assert.deepEqual(r.resource, { uid: "/subscriptions/x/sa1", name: "sa1", type: "storage_account", region: "westeurope", accountId: "sub-1" });
  assert.equal(r.remediationUrl, "https://learn.example.invalid/tls");
  assert.deepEqual(r.frameworks, ["CIS-3.0:3.15"]);
  assert.equal(r.observedAt, "2026-12-05T10:00:00Z");
});

test("the rule id (or control) is the primary identifier; an unmapped result is labelled and still kept", () => {
  assert.deepEqual(primaryId(adaptResult(RESULT)!), { text: "TR-azure-storage-min-tls", unmapped: false });
  assert.deepEqual(primaryId(adaptResult({ ...RESULT, rule_id: null })!), { text: "TC-DATA-02", unmapped: false });
  const unmapped = adaptResult({ ...RESULT, rule_id: null, tricognita_control: null });
  assert.ok(unmapped, "an unmapped result is never dropped");
  assert.deepEqual(primaryId(unmapped), { text: "Unmapped rule", unmapped: true });
  assert.equal(unmapped.engineCheckId, "storage_ensure_minimum_tls_version_12");
});

test("unsafe links and malformed ids are dropped, never rendered", () => {
  const r = adaptResult({ ...RESULT, remediation: { text: "x", url: "javascript:alert(1)" }, tricognita_control: "TC-../../x", rule_id: "../evil" })!;
  assert.equal(r.remediationUrl, null);
  assert.equal(r.tricognitaControl, null);
  assert.equal(r.ruleId, null);
  assert.equal(controlHref("TC-DATA-02"), "/dashboard/controls/TC-DATA-02");
  assert.equal(controlHref("TC-../x"), null);
  assert.equal(controlHref(null), null);
});

test("an unknown verdict maps to UNKNOWN, a row with no check or rule id is dropped", () => {
  assert.equal(adaptResult({ ...RESULT, verdict: "OK" })!.verdict, "UNKNOWN");
  assert.equal(adaptResult({ ...RESULT, engine_check_id: "", rule_id: null }), null);
  assert.equal(adaptResult(null), null);
});

test("a scan is mapped; a missing summary stays null (never zeros); progress is clamped", () => {
  const s = adaptScan({
    id: SCAN_ID, status: "running", engine: "prowler", engine_version: "5.54.0", provider: "azure",
    cloud_account_id: ACCOUNT, attempt: 1, created_at: "2026-12-05T10:00:00Z", progress: 140,
  })!;
  assert.equal(s.summary, null);
  assert.equal(s.progress, 100);
  assert.equal(adaptScan({ id: SCAN_ID, status: "running", progress: null })!.progress, null);
  assert.equal(adaptScan({ id: SCAN_ID, status: "weird" })!.status, "unknown");
  assert.equal(adaptScan({ status: "queued" }), null);
  const done = adaptScan({ id: SCAN_ID, status: "completed", summary: { pass: 3, fail: 1, not_assessed: 2, error: 0, muted: 1, manual: 1 } })!;
  assert.deepEqual(done.summary, { pass: 3, fail: 1, notAssessed: 2, error: 0, muted: 1, manual: 1 });
  assert.equal(adaptScanPage({ scans: [{ id: SCAN_ID, status: "queued" }, { nope: 1 }], next_cursor: "c1" }).scans.length, 1);
  assert.equal(adaptScanPage({ scans: [], next_cursor: "c1" }).nextCursor, "c1");
});

test("coverage keeps every expected check and computes counts when the API gives none", () => {
  const c = adaptCoverage({ checks: [{ check_id: "a", verdict: "PASS" }, { check_id: "b", verdict: "NOT_ASSESSED", reason: "no_output" }] });
  assert.equal(c.checks.length, 2);
  assert.equal(c.expected, 2);
  assert.deepEqual(c.counts, { pass: 1, not_assessed: 1 });
});

test("engines: provider status is the API's; anything unrecognised is 'unknown', never 'available'", () => {
  const e = adaptEngines([{ engine: "prowler", version: "5.54.0", providers: [{ provider: "Azure", status: "not_validated", checks: 160 }, { provider: "aws", status: "great" }] }]);
  assert.equal(e[0].providers[0].provider, "azure");
  assert.equal(e[0].providers[0].status, "not_validated");
  assert.equal(e[0].providers[1].status, "unknown");
});

// ── verdict display rules ───────────────────────────────────────────────────

test("only PASS is ever passing; MUTED, MANUAL, NOT_ASSESSED, ERROR and unknown never are", () => {
  for (const v of [...VERDICTS, "UNKNOWN" as const]) {
    assert.equal(VERDICT_DISPLAY[v].passing, v === "PASS", v);
    if (v !== "PASS") {
      assert.notEqual(VERDICT_DISPLAY[v].intent, "success", `${v} must not look like a pass`);
      assert.doesNotMatch(VERDICT_DISPLAY[v].label, /^pass/i, v);
    }
  }
  assert.equal(VERDICT_DISPLAY.MUTED.label, "Fail (muted)");
  assert.equal(VERDICT_DISPLAY.MANUAL.label, "Needs review");
  // MUTED over an underlying PASS is still not shown or counted as passing.
  const mp = describeResult({ verdict: "MUTED", reason: null, mutedStatus: "PASS" });
  assert.equal(mp.passing, false);
  assert.notEqual(mp.intent, "success");
  assert.doesNotMatch(mp.label, /pass/i);
});

test("NOT_ASSESSED and ERROR reasons are prominent and in plain language, never 'passed'", () => {
  for (const v of ["NOT_ASSESSED", "ERROR", "MUTED", "MANUAL"] as const) assert.equal(VERDICT_DISPLAY[v].reasonProminent, true);
  const cases: Array<[string, RegExp]> = [
    ["no_output", /no result/],
    ["not_executed", /not run/],
    ["no_resources_in_scope", /not a pass/],
    ["permission_denied: storage", /refused access to storage/],
    ["scanner_failed", /failed or timed out/],
  ];
  for (const [r, re] of cases) {
    const t = reasonText(r);
    assert.match(t, re, r);
    assert.doesNotMatch(t, /\bpassed\b/i, r);
  }
  assert.match(describeResult({ verdict: "ERROR", reason: "scanner_failed" }).reasonText, /no result/);
  assert.match(reasonText("", "NOT_ASSESSED"), /not a pass/);
  assert.match(reasonText("something_new"), /^Reason given: something_new$/);
});

test("summary rows list passing last, and a clean pass needs every bucket but PASS to be zero", () => {
  const s = { pass: 5, fail: 0, notAssessed: 1, error: 0, muted: 0, manual: 0 };
  assert.equal(summaryRows(s).at(-1)!.verdict, "PASS");
  assert.equal(isCleanPass(s), false, "a not-assessed check makes it not clean");
  assert.equal(isCleanPass({ ...s, notAssessed: 0 }), true);
  assert.equal(isCleanPass({ pass: 0, fail: 0, notAssessed: 0, error: 0, muted: 0, manual: 0 }), false, "no results is not clean");
  assert.equal(isCleanPass(null), false);
});

// ── polling ─────────────────────────────────────────────────────────────────

const scanAt = (status: string, progress: number | null = null): Scan => adaptScan({ id: SCAN_ID, status, progress })!;
function clock() {
  let t = 0;
  return { now: () => t, sleep: async (ms: number) => { t += ms; } };
}

test("polling ends on a terminal status and reports each update before it", async () => {
  const seq = [scanAt("queued"), scanAt("running", 40), scanAt("completed")];
  const seen: string[] = [];
  const out = await pollScan(SCAN_ID, { ...clock(), load: async () => seq.shift()!, onUpdate: (s) => seen.push(s.status) });
  assert.equal(out.kind, "terminal");
  assert.deepEqual(seen, ["queued", "running"]);
});

test("polling stops at the limit with 'still running', never a result", async () => {
  const out = await pollScan(SCAN_ID, { ...clock(), limitMs: 10_000, intervalMs: 3_000, load: async () => scanAt("running") });
  assert.equal(out.kind, "still_running");
});

test("polling: a 404 is 'unknown', a transient 5xx keeps asking, a 403 is thrown", async () => {
  const nf = await pollScan(SCAN_ID, { ...clock(), load: async () => { throw new ApiError(404, "gone"); } });
  assert.equal(nf.kind, "unknown");
  let n = 0;
  const flaky = await pollScan(SCAN_ID, { ...clock(), load: async () => { if (n++ < 2) throw new ApiError(503, "busy"); return scanAt("failed"); } });
  assert.equal(flaky.kind, "terminal");
  await assert.rejects(() => pollScan(SCAN_ID, { ...clock(), load: async () => { throw new ApiError(403, "no"); } }));
});

test("polling stops when aborted", async () => {
  const ctrl = new AbortController();
  ctrl.abort();
  const out = await pollScan(SCAN_ID, { ...clock(), signal: ctrl.signal, load: async () => scanAt("running") });
  assert.equal(out.kind, "stopped");
});

// ── 404 → not enabled ───────────────────────────────────────────────────────

test("an API without scanning (404) is 'not enabled', not an error and not an empty history", async () => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 })) as typeof fetch;
  let caught: unknown;
  try {
    await fetchScans();
  } catch (e) {
    caught = e;
  }
  assert.ok(caught, "a 404 must not resolve to an empty list");
  assert.equal(isScansNotEnabled(caught), true);
  assert.equal(isScansNotEnabled(new ApiError(502, "down")), false);
  assert.equal(isScansNotEnabled(new ApiError(403, "no")), false);
});

// ── create ──────────────────────────────────────────────────────────────────

test("start: every attempt carries the same Idempotency-Key and the engine comes from the caller", async () => {
  const keys: string[] = [];
  const bodies: unknown[] = [];
  const steps: Array<[number, unknown]> = [[504, { error: "backend_timeout" }], [202, { scan_id: SCAN_ID, status: "queued" }]];
  let i = 0;
  globalThis.fetch = (async (_u: string | URL, init?: RequestInit) => {
    keys.push(new Headers(init?.headers).get("Idempotency-Key") ?? "");
    bodies.push(JSON.parse(String(init?.body)));
    const [status, body] = steps[Math.min(i++, steps.length - 1)];
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  const out = await startScan({ cloudAccountId: ACCOUNT, engine: "prowler", provider: "AZURE" }, { sleep: async () => {} });
  assert.equal(out.scanId, SCAN_ID);
  assert.equal(keys.length, 2);
  assert.ok(checkIdempotencyKey(keys[0]).ok);
  assert.equal(keys[0], keys[1]);
  assert.deepEqual(bodies[0], { cloud_account_id: ACCOUNT, engine: "prowler", provider: "azure" });
});

test("start: a refusal is not retried", async () => {
  let calls = 0;
  globalThis.fetch = (async () => { calls++; return new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }); }) as typeof fetch;
  await assert.rejects(() => startScan({ cloudAccountId: ACCOUNT, engine: "prowler", provider: "azure" }, { sleep: async () => {} }));
  assert.equal(calls, 1);
});

// ── export ──────────────────────────────────────────────────────────────────

test("CSV guard: formula cells are neutralised, already-safe cells are unchanged, quoting survives", () => {
  const raw = 'check,title\r\nc1,=HYPERLINK("http://x")\r\nc2,"+1, @SUM(A1)"\r\nc3,\'=already\r\nc4,"multi\nline"\r\n';
  const out = guardCsv(raw);
  const rows = parseCsv(out);
  assert.deepEqual(rows[0], ["check", "title"]);
  assert.equal(rows[1][1], `'=HYPERLINK("http://x")`);
  assert.equal(rows[2][1], "'+1, @SUM(A1)");
  assert.equal(rows[3][1], "'=already");
  assert.equal(rows[4][1], "multi\nline");
  for (const r of rows) for (const c of r) assert.doesNotMatch(c, /^[=+\-@\t\r]/, c);
  assert.equal(guardCsv(out), out, "idempotent");
});

test("export: CSV comes from the server's /export and is guarded; an empty or failed export is an error", async () => {
  const urls: string[] = [];
  globalThis.fetch = (async (u: string | URL) => {
    urls.push(String(u));
    return new Response("check,title\r\nc1,=cmd|' /C calc'!A0\r\n", { status: 200, headers: { "Content-Type": "text/csv" } });
  }) as typeof fetch;
  const f = await exportScan(SCAN_ID, "csv");
  assert.equal(urls[0], `/api/scans/${SCAN_ID}/export?format=csv`);
  assert.match(f.text, /\r\nc1,'=cmd/);
  globalThis.fetch = (async () => new Response("", { status: 200 })) as typeof fetch;
  await assert.rejects(() => exportScan(SCAN_ID, "csv"));
  globalThis.fetch = (async () => new Response("{}", { status: 502 })) as typeof fetch;
  await assert.rejects(() => exportScan(SCAN_ID, "json"));
  globalThis.fetch = (async () => new Response("not json", { status: 200 })) as typeof fetch;
  await assert.rejects(() => exportScan(SCAN_ID, "json"));
});

// ── shared request validation ───────────────────────────────────────────────

test("create body is rebuilt from the allow-list; bad fields are refused", () => {
  const ok = checkCreateBody(JSON.stringify({ cloud_account_id: ACCOUNT, engine: "prowler", provider: "azure", checks: ["a_b", "a_b"], tenant_id: "other" }));
  assert.ok(ok.ok);
  assert.deepEqual(JSON.parse(ok.value), { cloud_account_id: ACCOUNT, engine: "prowler", provider: "azure", checks: ["a_b"] });
  const bad = (b: unknown) => { const r = checkCreateBody(JSON.stringify(b)); return r.ok ? "ok" : r.error; };
  assert.equal(bad({ engine: "prowler", provider: "azure" }), "cloud_account_id_required");
  assert.equal(bad({ cloud_account_id: ACCOUNT, engine: "Prowler!", provider: "azure" }), "invalid_engine");
  assert.equal(bad({ cloud_account_id: ACCOUNT, engine: "prowler", provider: "mainframe" }), "invalid_provider");
  assert.equal(bad({ cloud_account_id: ACCOUNT, engine: "prowler", provider: "azure", checks: ["../x"] }), "invalid_checks");
  assert.equal(checkCreateBody("nope").ok, false);
});

test("results query forwards only the documented filters, each validated", () => {
  const ok = checkResultsQuery(new URLSearchParams("engine=prowler&verdict=NOT_ASSESSED&severity=high&service=storage&framework=CIS-3.0&q=tls&limit=100&cursor=abc&tenant=x"));
  assert.ok(ok.ok);
  assert.equal(ok.value, "engine=prowler&verdict=NOT_ASSESSED&severity=high&service=storage&framework=CIS-3.0&q=tls&limit=100&cursor=abc");
  for (const q of ["verdict=OK", "severity=urgent", "service=a/b", "limit=0", "limit=9999", "cursor=%2F..", "engine=A B", "q=%00"]) {
    assert.equal(checkResultsQuery(new URLSearchParams(q)).ok, false, q);
  }
});

test("export: an API-supplied attribution survives the CSV guard and the JSON passthrough", async () => {
  const attribution = "Includes content derived from open-source projects. See https://tricognita.com/legal/open-source";
  const csv = `a,b\r\n1,2\r\n# ${attribution}\r\n`;
  assert.ok(guardCsv(csv).includes(`# ${attribution}`));
  const json = JSON.stringify({ attribution, results: [] });
  globalThis.fetch = (async () => new Response(json, { status: 200 })) as typeof fetch;
  const out = await exportScan(SCAN_ID, "json");
  assert.equal(JSON.parse(out.text).attribution, attribution);
});

test("export: an expired session (401) is refreshed once and the export retried; a failed refresh or a 403 is not", async () => {
  const calls: string[] = [];
  let exportCalls = 0;
  globalThis.fetch = (async (u: string | URL) => {
    const url = String(u);
    calls.push(url);
    if (url === "/api/auth/refresh") return new Response("{}", { status: 200 });
    exportCalls += 1;
    return exportCalls === 1
      ? new Response("{}", { status: 401 })
      : new Response("check,title\r\nc1,ok\r\n", { status: 200, headers: { "Content-Type": "text/csv" } });
  }) as typeof fetch;
  const f = await exportScan(SCAN_ID, "csv");
  assert.match(f.text, /c1,ok/);
  assert.deepEqual(calls, [`/api/scans/${SCAN_ID}/export?format=csv`, "/api/auth/refresh", `/api/scans/${SCAN_ID}/export?format=csv`]);

  // 403 is a real refusal: no refresh, no retry.
  calls.length = 0;
  globalThis.fetch = (async (u: string | URL) => {
    calls.push(String(u));
    return new Response("{}", { status: 403 });
  }) as typeof fetch;
  await assert.rejects(() => exportScan(SCAN_ID, "csv"), (e: ApiError) => e.status === 403);
  assert.deepEqual(calls, [`/api/scans/${SCAN_ID}/export?format=csv`]);
});

test("resultUnitsNote says results are per check per resource and contrasts coverage checks", () => {
  const s = { pass: 53, fail: 125, notAssessed: 133, error: 0, muted: 0, manual: 5 };
  const n = resultUnitsNote(s, { counts: { fail: 58 }, expected: 210 });
  assert.match(n, /316 results in total/);
  assert.match(n, /210 checks expected, 58 with at least one failed result/);
  assert.doesNotMatch(resultUnitsNote(s, null), /Coverage tab/);
  assert.match(resultUnitsNote({ ...s, pass: 1, fail: 0, notAssessed: 0, manual: 0 }, null), /1 result in total/);
});
