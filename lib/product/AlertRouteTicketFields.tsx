"use client";

import * as React from "react";
import {
  JIRA_ACCOUNT_ID_MAX_LEN,
  JIRA_ASSIGNEE_MAP_MAX_BYTES,
  JIRA_ASSIGNEE_MAP_MAX_ENTRIES,
  jiraAssigneeMapBytes,
  type JiraAssigneeRow,
} from "@/lib/domain/alert-route-types";
import { Button, VStack } from "@/lib/ui";

/**
 * Ticket owner assignment controls for alert routes:
 *   - Jira: optional assignee map (e-mail -> Jira account ID), masked on read.
 *   - ServiceNow: assign_by_email switch.
 *
 * Plain text only; never echoes saved e-mail addresses or account IDs.
 */

const INPUT =
  "rounded-[var(--radius)] border border-[var(--border-default)] bg-[var(--surface-canvas)] px-2 py-1.5 text-[var(--text-sm)] text-[var(--fg)] w-full min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]";
const LABEL = "text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]";

function mapUsage(rows: readonly JiraAssigneeRow[]): { count: number; bytes: number } {
  const preview: Record<string, string> = {};
  for (const row of rows) {
    const email = row.email.trim().toLowerCase();
    const accountId = row.accountId.trim();
    if (email !== "" && accountId !== "") {
      preview[email] = accountId;
    }
  }
  return {
    count: Object.keys(preview).length,
    bytes: jiraAssigneeMapBytes(preview),
  };
}

export function JiraAssigneeMapEditor({
  rows,
  savedMasked = false,
  disabled = false,
  error = null,
  onChange,
}: {
  rows: readonly JiraAssigneeRow[];
  /** True when the saved route already has a masked assignee map. */
  savedMasked?: boolean;
  disabled?: boolean;
  error?: string | null;
  onChange: (rows: JiraAssigneeRow[]) => void;
}) {
  const idPrefix = React.useId();
  const usage = mapUsage(rows);
  const canAdd = !disabled && rows.length < JIRA_ASSIGNEE_MAP_MAX_ENTRIES;

  function updateRow(index: number, patch: Partial<JiraAssigneeRow>) {
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  function addRow() {
    if (!canAdd) return;
    onChange([...rows, { email: "", accountId: "" }]);
  }

  function removeRow(index: number) {
    onChange(rows.filter((_, i) => i !== index));
  }

  return (
    <fieldset className="rounded-[var(--radius-panel)] border border-[var(--border-subtle)] p-3" disabled={disabled}>
      <legend className="px-1 text-[var(--text-xs)] font-medium text-[var(--fg)]">
        Assignee map (optional)
      </legend>
      <VStack gap="sm">
        <p className="text-[var(--text-xs)] text-[var(--fg-muted)] break-words">
          {savedMasked
            ? "Saved, not shown. Enter new rows below only if you want to replace the saved map."
            : "Map a finding owner's e-mail address to a Jira account ID when a new issue is created."}
        </p>

        <p className="text-[10px] text-[var(--fg-subtle)] tabular-nums">
          {usage.count} / {JIRA_ASSIGNEE_MAP_MAX_ENTRIES} entries · {usage.bytes} / {JIRA_ASSIGNEE_MAP_MAX_BYTES} bytes
        </p>

        {rows.length > 0 && (
          <ul className="space-y-3" aria-label="Jira assignee map rows">
            {rows.map((row, index) => {
              const emailId = `${idPrefix}-email-${index}`;
              const accountId = `${idPrefix}-account-${index}`;
              return (
                <li
                  key={index}
                  className="flex flex-col gap-2 sm:grid sm:grid-cols-[1fr_1fr_auto] sm:items-end"
                >
                  <div className="flex flex-col gap-1 min-w-0">
                    <label htmlFor={emailId} className={LABEL}>
                      E-mail address
                    </label>
                    <input
                      id={emailId}
                      type="email"
                      className={INPUT + " font-mono"}
                      placeholder="owner@example.com"
                      maxLength={254}
                      value={row.email}
                      disabled={disabled}
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(e) => updateRow(index, { email: e.target.value })}
                    />
                  </div>
                  <div className="flex flex-col gap-1 min-w-0">
                    <label htmlFor={accountId} className={LABEL}>
                      Jira account ID
                    </label>
                    <input
                      id={accountId}
                      type="text"
                      className={INPUT + " font-mono"}
                      maxLength={JIRA_ACCOUNT_ID_MAX_LEN}
                      value={row.accountId}
                      disabled={disabled}
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(e) => updateRow(index, { accountId: e.target.value })}
                    />
                  </div>
                  <div className="sm:pb-px">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={disabled}
                      aria-label={`Remove assignee row ${index + 1}`}
                      onClick={() => removeRow(index)}
                    >
                      Remove
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        <div>
          <Button type="button" variant="secondary" size="sm" disabled={!canAdd} onClick={addRow}>
            Add row
          </Button>
        </div>

        {error && (
          <p role="alert" className="text-[var(--text-xs)] text-[var(--status-danger)] break-words">
            {error}
          </p>
        )}
      </VStack>
    </fieldset>
  );
}

export function ServiceNowAssignByEmailToggle({
  checked,
  disabled = false,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const inputId = React.useId();
  const helpId = React.useId();

  return (
    <div className="rounded-[var(--radius-panel)] border border-[var(--border-subtle)] p-3">
      <div className="flex items-start gap-2.5">
        <input
          id={inputId}
          type="checkbox"
          role="switch"
          aria-checked={checked}
          aria-describedby={helpId}
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
          className="mt-0.5 size-4 shrink-0 rounded-[var(--radius-tight)] border border-[var(--border-default)] accent-[var(--brand-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]"
        />
        <div className="min-w-0">
          <label htmlFor={inputId} className="text-[var(--text-sm)] text-[var(--fg)] cursor-pointer break-words">
            Assign to the finding&apos;s owner by e-mail
          </label>
          <p id={helpId} className="mt-0.5 text-[var(--text-xs)] text-[var(--fg-muted)] break-words">
            Only applies when creating a new incident. If off, the owner&apos;s name is added to the description instead.
          </p>
        </div>
      </div>
    </div>
  );
}

export function RouteTicketSummary({
  route,
}: {
  route: { routeType: string; assigneeMapSaved?: boolean; assignByEmail?: boolean };
}) {
  if (route.routeType === "jira" && route.assigneeMapSaved) {
    return (
      <p className="text-[var(--text-xs)] text-[var(--fg-muted)] break-words">
        Assignee map: saved, not shown.
      </p>
    );
  }
  if (route.routeType === "servicenow") {
    return (
      <p className="text-[var(--text-xs)] text-[var(--fg-muted)] break-words">
        Assign to the finding&apos;s owner by e-mail: {route.assignByEmail ? "On" : "Off"}.
      </p>
    );
  }
  return null;
}
