import assert from "node:assert/strict";
import { test } from "node:test";
import {
  planFindingTicketRequest,
  safeHttpsTicketLink,
  ticketFixedCommentLabel,
  ticketMismatchNotice,
  ticketReasonLabel,
  ticketServiceLabel,
  ticketStatusGroupLabel,
  validateFindingTicketResponse,
  type FindingTicketResponse,
} from "./finding-ticket";

const ID = "11111111-1111-4111-8111-111111111111";

const SAMPLE: FindingTicketResponse = {
  findingId: ID,
  findingStatus: "open",
  link: "https://tickets.example.com/browse/SEC-1",
  key: "SEC-1",
  status: "In Review",
  statusGroup: "in_progress",
  state: "ok",
  lastReadAt: "2026-12-20T10:00:00Z",
  lastGoodReadAt: "2026-12-20T10:00:00Z",
  mismatch: false,
  tickets: [
    {
      routeId: "22222222-2222-4222-8222-222222222222",
      routeType: "jira",
      link: "https://tickets.example.com/browse/SEC-1",
      key: "SEC-1",
      externalId: "SEC-1",
      status: "In Review",
      statusGroup: "in_progress",
      state: "ok",
      lastReadAt: "2026-12-20T10:00:00Z",
      lastGoodReadAt: "2026-12-20T10:00:00Z",
      fixedCommentStatus: "none",
      fixedCommentAt: null,
      mismatch: false,
    },
  ],
};

test("planFindingTicketRequest accepts only valid UUIDs and lowercases them", () => {
  assert.deepEqual(planFindingTicketRequest(ID.toUpperCase()), {
    ok: true,
    path: `/api/findings/${ID}/ticket`,
  });
  assert.equal(planFindingTicketRequest("not-a-uuid").ok, false);
  assert.equal(planFindingTicketRequest("../secret").ok, false);
});

test("validateFindingTicketResponse accepts valid answers and rejects malformed ones", () => {
  assert.equal(validateFindingTicketResponse(SAMPLE), null);
  assert.equal(validateFindingTicketResponse({ ...SAMPLE, state: "none", tickets: [] }), null);
  assert.notEqual(validateFindingTicketResponse({}), null);
  assert.notEqual(validateFindingTicketResponse({ ...SAMPLE, state: "bogus" }), null);
  assert.notEqual(validateFindingTicketResponse({ ...SAMPLE, tickets: "nope" }), null);
  assert.notEqual(
    validateFindingTicketResponse({ ...SAMPLE, tickets: [{ ...SAMPLE.tickets[0], state: "none" }] }),
    null,
  );
  assert.notEqual(
    validateFindingTicketResponse({ ...SAMPLE, tickets: [{ ...SAMPLE.tickets[0], mismatch: "yes" }] }),
    null,
  );
});

test("safeHttpsTicketLink allows only clean https URLs without credentials", () => {
  assert.equal(
    safeHttpsTicketLink("https://tickets.example.com/browse/SEC-1"),
    "https://tickets.example.com/browse/SEC-1",
  );
  assert.equal(safeHttpsTicketLink("http://tickets.example.com/browse/SEC-1"), null);
  assert.equal(safeHttpsTicketLink("javascript:alert(1)"), null);
  assert.equal(safeHttpsTicketLink("data:text/html,<script>alert(1)</script>"), null);
  assert.equal(safeHttpsTicketLink("https://user:pass@tickets.example.com/browse/SEC-1"), null);
  assert.equal(safeHttpsTicketLink("/browse/SEC-1"), null);
  assert.equal(safeHttpsTicketLink(""), null);
});

test("labels turn known values into plain words and keep unknown values honest", () => {
  assert.equal(ticketServiceLabel("jira"), "Jira");
  assert.equal(ticketServiceLabel("servicenow"), "ServiceNow");
  assert.equal(ticketServiceLabel(""), "Unknown service");

  assert.equal(ticketStatusGroupLabel("open"), "Open");
  assert.equal(ticketStatusGroupLabel("in_progress"), "In progress");
  assert.equal(ticketStatusGroupLabel("done"), "Done");
  assert.equal(ticketStatusGroupLabel("unknown"), "Not known");
  assert.equal(ticketStatusGroupLabel(""), "Not known");

  assert.equal(ticketReasonLabel(undefined), "Not read yet");
  assert.equal(ticketReasonLabel("not_read_yet"), "Not read yet");
  assert.equal(ticketReasonLabel("unauthorized"), "Sign-in details were rejected");
  assert.equal(ticketReasonLabel("custom_error_code"), "Custom error code");

  assert.equal(ticketFixedCommentLabel(""), "Not added");
  assert.equal(ticketFixedCommentLabel("added"), "Added");
  assert.equal(ticketFixedCommentLabel("failed"), "Could not be added");

  assert.equal(ticketMismatchNotice({ mismatch: false, notice: "ignored" }), null);
  assert.equal(ticketMismatchNotice({ mismatch: true, notice: "Done while open" }), "Done while open");
  assert.match(ticketMismatchNotice({ mismatch: true }) ?? "", /last scan still sees this problem/i);
});
