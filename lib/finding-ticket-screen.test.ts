/** Rendering checks for linked tickets and alert route ticket owner controls. */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FindingTicketList } from "@/lib/product/FindingTicket";
import {
  JiraAssigneeMapEditor,
  RouteTicketSummary,
  ServiceNowAssignByEmailToggle,
} from "@/lib/product/AlertRouteTicketFields";
import type { FindingTicketResponse } from "@/lib/api/finding-ticket";

const BASE: FindingTicketResponse = {
  findingId: "11111111-1111-4111-8111-111111111111",
  findingStatus: "open",
  link: "",
  key: "",
  status: "",
  statusGroup: "unknown",
  state: "none",
  lastReadAt: null,
  lastGoodReadAt: null,
  mismatch: false,
  tickets: [],
};

test("no linked ticket renders one quiet sentence", () => {
  const html = renderToStaticMarkup(React.createElement(FindingTicketList, { data: BASE }));
  assert.match(html, /No ticket is linked to this finding\./);
  assert.doesNotMatch(html, /<a /);
});

test("linked ticket renders https link in new tab, plain text otherwise, escapes HTML, and never looks like finding status", () => {
  const data: FindingTicketResponse = {
    ...BASE,
    state: "ok",
    tickets: [
      {
        routeId: "r-1",
        routeType: "jira",
        link: "https://tickets.example.com/browse/EX-1",
        key: "EX-1",
        externalId: "EX-1",
        status: "<script>alert(1)</script> In Review",
        statusGroup: "in_progress",
        state: "ok",
        lastReadAt: "2026-12-20T10:00:00Z",
        lastGoodReadAt: "2026-12-20T10:00:00Z",
        fixedCommentStatus: "added",
        fixedCommentAt: "2026-12-21T11:00:00Z",
        mismatch: false,
      },
      {
        routeId: "r-2",
        routeType: "servicenow",
        link: "javascript:alert(1)",
        key: "INC0000001",
        externalId: "sys-1",
        status: "Closed",
        statusGroup: "done",
        state: "ok",
        lastReadAt: "2026-12-20T10:00:00Z",
        lastGoodReadAt: "2026-12-20T10:00:00Z",
        fixedCommentStatus: "none",
        fixedCommentAt: null,
        mismatch: true,
        notice: "Ticket is done, but the latest scan still reports the finding open.",
      },
    ],
  };

  const html = renderToStaticMarkup(React.createElement(FindingTicketList, { data }));
  assert.match(html, /<a href="https:\/\/tickets\.example\.com\/browse\/EX-1" target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /opens in a new tab/);
  assert.ok(!html.includes("javascript:alert(1)"));
  assert.ok(html.includes("INC0000001"));
  assert.ok(html.includes("Jira"));
  assert.ok(html.includes("ServiceNow"));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt; In Review"));
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("In progress"));
  assert.ok(html.includes("Done"));
  assert.ok(html.includes("Added"));
  assert.ok(html.includes("Not added"));
  assert.ok(html.includes("Ticket is done, but the latest scan still reports the finding open."));

  // Ticket status must never reuse finding status pill/colour styling.
  assert.doesNotMatch(html, /rounded-full/);
  assert.doesNotMatch(html, /status-success|status-danger|status-warning|var\(--success|var\(--ember|var\(--amber-clay/);
});

test("unknown ticket state shows Not known, plain reason, and last good read time", () => {
  const data: FindingTicketResponse = {
    ...BASE,
    state: "unknown",
    tickets: [
      {
        routeId: "r-1",
        routeType: "jira",
        link: "http://tickets.example.com/browse/EX-2",
        key: "EX-2",
        externalId: "EX-2",
        status: "",
        statusGroup: "unknown",
        state: "unknown",
        reason: "not_read_yet",
        lastReadAt: "2026-12-20T10:00:00Z",
        lastGoodReadAt: null,
        fixedCommentStatus: "none",
        fixedCommentAt: null,
        mismatch: false,
      },
    ],
  };

  const html = renderToStaticMarkup(React.createElement(FindingTicketList, { data }));
  assert.doesNotMatch(html, /<a /);
  assert.ok(html.includes("Not known"));
  assert.ok(html.includes("Not read yet"));
  assert.ok(html.includes("Last good read"));
  assert.ok(html.includes("None yet"));
});

test("Jira assignee map editor shows masked saved note, labels, limits, and validation alert", () => {
  const html = renderToStaticMarkup(
    React.createElement(JiraAssigneeMapEditor, {
      rows: [{ email: "owner@example.com", accountId: "acct-123" }],
      savedMasked: true,
      error: "Each row needs both an e-mail address and a Jira account ID.",
      onChange: () => {},
    }),
  );
  assert.match(html, /Saved, not shown/);
  assert.match(html, /1 \/ 100 entries/);
  assert.match(html, /4096 bytes/);
  assert.match(html, /E-mail address/);
  assert.match(html, /Jira account ID/);
  assert.match(html, /Remove assignee row 1/);
  assert.match(html, /role="alert"/);
});

test("ServiceNow switch and route ticket summaries render accessible labels and honest masked state", () => {
  const toggleHtml = renderToStaticMarkup(
    React.createElement(ServiceNowAssignByEmailToggle, { checked: true, onChange: () => {} }),
  );
  assert.match(toggleHtml, /role="switch"/);
  assert.match(toggleHtml, /aria-checked="true"/);
  assert.match(toggleHtml, /Assign to the finding&#x27;s owner by e-mail/);

  const jiraSummary = renderToStaticMarkup(
    React.createElement(RouteTicketSummary, { route: { routeType: "jira", assigneeMapSaved: true } }),
  );
  assert.match(jiraSummary, /Assignee map: saved, not shown\./);

  const snSummary = renderToStaticMarkup(
    React.createElement(RouteTicketSummary, { route: { routeType: "servicenow", assignByEmail: true } }),
  );
  assert.match(snSummary, /Assign to the finding&#x27;s owner by e-mail: On\./);
});
