/** What the finding screens show about ownership: read only by default, a warning for an inactive owner. */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OwnershipForm, OwnershipSummary } from "@/lib/product/FindingOwnership";
import type { FindingOwnership } from "@/lib/api/finding-ownership";
import type { FindingSla } from "@/lib/api/finding-sla";

const own: FindingOwnership = { owner: { id: "u-1", name: "Person One" }, due_date: "2027-01-05", overdue: true, note: "rotate first", version: 2, updated_at: "2026-12-20T10:00:00Z" };
const inactive: FindingOwnership = { ...own, owner: null, owner_inactive: true };
const late: FindingSla = { status: "overdue", dueDate: "2027-01-05", source: "manual", daysOverdue: 2 };
const summary = (o: FindingOwnership | null, sla: FindingSla | null = null) => renderToStaticMarkup(React.createElement(OwnershipSummary, { ownership: o, sla }));
const form = (o: FindingOwnership | null) =>
  renderToStaticMarkup(React.createElement(OwnershipForm, {
    ownership: o, people: [{ id: "u-2", name: "Person Two" }], onSave: async () => {}, onCancel: () => {}, onReload: () => {},
  }));

test("the summary shows owner, due date, overdue mark and note, and offers no controls", () => {
  const html = summary(own, late);
  for (const s of ["Person One", "05 Jan 2027", "Overdue", "rotate first"]) assert.ok(html.includes(s), s);
  assert.doesNotMatch(html, /<(button|select|input|textarea)/);
  assert.doesNotMatch(summary(own), /Overdue/);
  assert.match(summary(null), /Unassigned/);
  assert.match(summary(inactive), /Owner no longer active/);
});

test("the form keeps the current owner selected, and warns when that owner is inactive", () => {
  assert.match(form(own), /<option value="u-1" selected="">Person One/);
  assert.doesNotMatch(form(own), /no longer active/);
  const html = form(inactive);
  assert.match(html, /role="alert"/);
  assert.match(html, /no longer active/);
  assert.match(html, /<option value="__keep__" selected="">Keep the current owner/);
  assert.match(form(null), /<option value="" selected="">Unassigned/);
});
