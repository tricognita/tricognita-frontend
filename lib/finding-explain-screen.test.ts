/** Rendering checks for finding AI explanations: order, plain text, honest unknowns, no status styling. */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AiExplainDisabledNotice, ExplainAnswerView } from "@/lib/product/FindingExplain";
import type { FindingExplanation } from "@/lib/api/finding-explain";

const explanation: FindingExplanation = {
  findingId: "11111111-1111-4111-8111-111111111111",
  verdict: {
    status: "not_assessed",
    severity: "high",
    lastAssessment: "not_assessed",
    notAssessedReason: "Access denied",
    controlStatus: "NOT_ASSESSED",
    evidenceState: "missing",
    source: "database",
  },
  model: { provider: "bedrock", model: "example-model" },
  untrustedDataNotice: "Supplied as untrusted data.",
  statements: [
    { text: "<script>alert(1)</script> Example finding text for example.com", refs: ["R1", "R2"] },
  ],
  references: [
    { id: "R1", kind: "finding", label: "Example bucket" },
    { id: "R2", kind: "evidence", label: "evidence missing" },
  ],
  guardrails: {
    toolsEnabled: false,
    droppedStatements: 0,
    droppedInvalidRefs: 0,
    droppedPassedClaims: 0,
  },
  promptHash: "hash",
  generatedAt: "2026-12-20T10:00:00Z",
};

test("verdict appears before AI text, HTML is escaped, references name kind and label, and AI text never looks like a status", () => {
  const html = renderToStaticMarkup(React.createElement(ExplainAnswerView, { explanation }));
  const dataIdx = html.indexOf("From your data");
  const aiIdx = html.indexOf("Written by AI, may be wrong");
  assert.ok(dataIdx >= 0);
  assert.ok(aiIdx > dataIdx);

  assert.match(html, /Not assessed/);
  assert.match(html, /Access denied/);
  assert.match(html, /Missing/);
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("finding: Example bucket"));
  assert.ok(html.includes("evidence: evidence missing"));

  assert.doesNotMatch(html, /rounded-full/);
  assert.doesNotMatch(html, /status-success|status-danger|status-warning/);
});

test("administrator disabled notice is one sentence with a link to organisation settings", () => {
  const off = renderToStaticMarkup(React.createElement(AiExplainDisabledNotice, { providerConfigured: true }));
  const none = renderToStaticMarkup(React.createElement(AiExplainDisabledNotice, { providerConfigured: false }));
  assert.match(off, /href="\/dashboard\/admin\/settings"/);
  assert.match(none, /href="\/dashboard\/admin\/settings"/);
  assert.match(off, /AI explanations are off for your organisation/);
  assert.match(none, /no AI provider is configured/);
});
