"use client";

import * as React from "react";
import { Badge, Button, DateTime, EmptyState, HStack, VStack } from "@/lib/ui";
import { ORG_CONNECT_MAX, organizationNote, resultText, words, type Organization, type OrgResult } from "@/lib/api/organization";

/** The organization as the last scan read it. For administrators only: the caller decides who sees it. */
export function OrganizationView({
  organization,
  selected,
  busy,
  results,
  error,
  onToggle,
  onConnect,
}: {
  organization: Organization;
  selected: readonly string[];
  busy: boolean;
  results: OrgResult[] | null;
  error: string | null;
  onToggle: (accountId: string) => void;
  onConnect: () => void;
}) {
  const note = organizationNote(organization);
  const accounts = organization.accounts ?? [];
  const full = selected.length >= ORG_CONNECT_MAX;
  const nameOf = (id: string) => accounts.find((a) => a.id === id)?.name || "Account";

  return (
    <VStack gap="sm">
      <HStack gap="sm" align="center" className="flex-wrap">
        <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">
          {organization.observedAt ? <>Read <DateTime value={organization.observedAt} variant="both" /></> : "Never read"}
        </span>
        {organization.simulated && <Badge size="xs" intent="warning">Simulated data</Badge>}
      </HStack>

      {note ? (
        <EmptyState variant="bordered" title={note.title} description={note.description} />
      ) : (
        <>
          <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
            The read-only role must already exist in each member account before you connect it. Nothing is created in AWS.
          </p>
          {accounts.length === 0 && <p className="text-[var(--text-xs)] text-[var(--fg)]">The last scan listed no member accounts.</p>}
          <ul aria-label="Member accounts" className="max-h-80 space-y-1 overflow-y-auto">
            {accounts.map((a) => (
              <li key={a.id}>
                <label className="flex flex-wrap items-center gap-2 text-[var(--text-xs)]">
                  <input
                    type="checkbox"
                    aria-label={`Select ${a.name} ${a.id}`}
                    checked={selected.includes(a.id)}
                    disabled={busy || !a.connectable || (full && !selected.includes(a.id))}
                    onChange={() => onToggle(a.id)}
                  />
                  <span className="break-words font-medium text-[var(--fg)]">{a.name || "Unnamed"}</span>
                  <span className="font-mono text-[var(--fg-muted)]">{a.id}</span>
                  <Badge size="xs" intent={a.status === "ACTIVE" ? "neutral" : "warning"}>{words(a.status)}</Badge>
                  <span className="text-[var(--fg-muted)]">
                    {a.connectionStatus ? `Connection: ${words(a.connectionStatus)}` : a.connectable ? "Not connected" : "Not connected, cannot be connected"}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          <HStack gap="sm" align="center">
            <Button size="sm" loading={busy} disabled={busy || selected.length === 0} onClick={onConnect}>
              Connect and scan
            </Button>
            <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">
              {selected.length} selected, at most {ORG_CONNECT_MAX}
            </span>
          </HStack>
        </>
      )}

      <div aria-live="polite">
        {error && <p role="alert" className="break-words text-[var(--text-xs)] text-[var(--fg)]">{error}</p>}
        {results && (
          <ul aria-label="Result per account" className="space-y-1 text-[var(--text-xs)] text-[var(--fg)]">
            {results.map((r) => (
              <li key={r.accountId} className="break-words">
                <span className="font-medium">{nameOf(r.accountId)}</span> <span className="font-mono text-[var(--fg-muted)]">{r.accountId}</span>: {resultText(r)}
              </li>
            ))}
          </ul>
        )}
      </div>
    </VStack>
  );
}
