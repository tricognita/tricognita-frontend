import test from "node:test";
import assert from "node:assert/strict";
import { auditFilterProblem, fetchAuditEvents } from "./audit";
import { ApiError } from "./client";

const realFetch = globalThis.fetch;
test.afterEach(() => {
  globalThis.fetch = realFetch;
});

test("auditFilterProblem validates date ranges and max lengths", () => {
  assert.equal(auditFilterProblem({}), null);
  assert.equal(auditFilterProblem({ from: "2026-12-01", to: "2026-12-30", actor: "admin", action: "login" }), null);
  assert.match(auditFilterProblem({ from: "12/01/2026" }) ?? "", /From must be a real date/);
  assert.match(auditFilterProblem({ to: "2026-13-45" }) ?? "", /To must be a real date/);
  assert.match(auditFilterProblem({ from: "2026-12-30", to: "2026-12-01" }) ?? "", /From must not be after To/);
  assert.match(auditFilterProblem({ actor: "a".repeat(101) }) ?? "", /at most 100 characters/);
  assert.match(auditFilterProblem({ action: "b".repeat(101) }) ?? "", /at most 100 characters/);
});

test("fetchAuditEvents encodes trimmed filters, keeps primitive details only, and handles empty pages", async () => {
  const calls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    if (calls.length === 1) {
      return new Response(
        JSON.stringify({
          events: [
            {
              seq: 42,
              actor: "operator@example.invalid",
              action: "cloud_account.connect",
              resource: "account/example",
              metadata: {
                ok: true,
                count: 1,
                note: "connected",
                extra: null,
                nested: { secret: "should-be-dropped" },
                arr: ["should-be-dropped"],
              },
              createdAt: "2026-12-30T10:00:00Z",
            },
          ],
          nextBefore: 41,
        }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify({}), { status: 200 });
  }) as typeof fetch;

  const page = await fetchAuditEvents({ actor: "  operator@example.invalid  ", action: "   ", from: "2026-12-01" }, 50);
  assert.equal(calls[0], "/api/audit/events?actor=operator%40example.invalid&from=2026-12-01&before=50");
  assert.equal(page.nextBefore, 41);
  assert.deepEqual(page.events[0].details, { ok: true, count: 1, note: "connected", extra: null });

  const empty = await fetchAuditEvents();
  assert.equal(calls[1], "/api/audit/events");
  assert.deepEqual(empty, { events: [], nextBefore: null });
});

test("fetchAuditEvents propagates 401, 403, and 502 without leaking secrets or returning empty lists", async () => {
  const secret = "tok_live_audit_secret_should_not_leak";
  for (const [status, body] of [
    [401, { error: "authentication_required", token: secret }],
    [403, { error: "forbidden", token: secret }],
    [502, { error: "backend_unreachable", token: secret }],
  ] as const) {
    globalThis.fetch = (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
    await assert.rejects(
      () => fetchAuditEvents(),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.status, status);
        assert.doesNotMatch(err.message, new RegExp(secret));
        return true;
      },
    );
  }
});
