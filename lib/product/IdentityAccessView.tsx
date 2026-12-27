"use client";

import * as React from "react";
import Link from "next/link";
import { Card, DataTable, EmptyState, Section, VStack } from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { ADMIN_LABEL, emptyText, kindLabel, serviceUse, suggestionText, type Identities, type Identity, type IdentityDetail, type ServiceAccess } from "@/lib/api/security-graph";
import { GraphCoverageNotes, ScoreReasons, accountName, nodeHref } from "./GraphShared";

const INCOMPLETE = "Not everything about it was read, so the real risk may be higher.";

export function IdentityRanking({ data }: { data: Identities }) {
  const empty = emptyText(data.accounts, { title: "No identities found", description: "The accounts were read and have no users or roles." });
  const columns: Column<Identity>[] = [
    {
      id: "name", header: "Identity", mobile: "title",
      cell: (i) => (
        <VStack gap="xs" className="min-w-0">
          <Link className="break-all font-medium underline" href={`/dashboard/identity-risk?identity=${i.id}`}>{i.name}</Link>
          <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">{kindLabel(i.kind)}</span>
        </VStack>
      ),
    },
    { id: "score", header: "Risk score", mobile: "status", cell: (i) => <span className="tabular-nums" title={i.complete ? undefined : INCOMPLETE}>{i.complete ? i.score : `At least ${i.score}`}</span> },
    { id: "access", header: "Access", mobile: "supporting", cell: (i) => ADMIN_LABEL[i.admin] },
    { id: "why", header: "Main reason", mobile: "supporting", cell: (i) => i.reasons[0]?.text ?? (i.complete ? "No risk found in what is checked" : INCOMPLETE) },
    { id: "account", header: "Account", mobile: "supporting", cell: (i) => accountName(data.accounts, i.connectionId) },
  ];
  return (
    <VStack gap="sm">
      <GraphCoverageNotes accounts={data.accounts} />
      {data.identities.length === 0 ? <EmptyState variant="bordered" title={empty.title} description={empty.description} /> : (
        <>
          <DataTable caption="Identities by risk" rows={data.identities} columns={columns} getRowKey={(i) => i.id} />
          <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
            Showing {data.identities.length} of {data.total}, highest score first.
            {data.incomplete > 0 && ` ${data.incomplete} could not be read completely.`}
          </p>
        </>
      )}
    </VStack>
  );
}

export function IdentityDetailView({ data }: { data: IdentityDetail }) {
  const i = data.identity;
  const columns: Column<ServiceAccess>[] = [
    { id: "service", header: "Service", mobile: "title", cell: (s) => s.service },
    {
      id: "allowed", header: "Actions", mobile: "supporting",
      cell: (s) => `${s.allowed} of ${s.total} allowed${s.unknown > 0 ? `, ${s.unknown} could not be decided` : ""}`,
    },
    { id: "where", header: "Resources", mobile: "supporting", cell: (s) => (s.allowed === 0 ? "Not decided" : s.allResources ? "All" : "Some") },
    { id: "used", header: "Last used", mobile: "supporting", cell: (s) => serviceUse(s, data.lastUsedKnown) },
    { id: "policies", header: "Granted by", mobile: "supporting", cell: (s) => <span className="break-words">{s.policies.join(", ")}</span> },
  ];
  return (
    <VStack gap="lg">
      <Card>
        <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">{kindLabel(i.kind)} in {accountName([data.account], data.account.id)}</p>
        <h2 className="break-all text-[var(--text-lg)] font-medium text-[var(--fg)]">{i.name}</h2>
        <p className="text-[var(--text-sm)] text-[var(--fg)]">Risk score {i.complete ? "" : "at least "}{i.score} of 100 · Access: {ADMIN_LABEL[i.admin].toLowerCase()}</p>
        {i.reasons.length > 0 ? <ScoreReasons reasons={i.reasons} label="Why this score" /> : (
          <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">Nothing that is checked adds to its risk.</p>
        )}
        {!i.complete && <p className="mt-2 text-[var(--text-xs)] text-[var(--fg)]">{INCOMPLETE}{i.unread.length > 0 && ` Not read: ${i.unread.join(", ")}.`}</p>}
        <Link className="mt-2 inline-block text-[var(--text-xs)] underline" href={nodeHref(i.id)}>Show in the security graph</Link>
      </Card>
      {i.kind !== "root_user" && (
        <>
          <Section title="Suggestions to reduce access" description="Nothing here is applied. Have a second person review a change before you make it in AWS." spacing="sm">
            {data.serviceLinked ? <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">AWS manages this role for one of its services, so its access cannot be changed.</p> : (
              <VStack gap="sm">
                {!data.lastUsedKnown && <p className="text-[var(--text-xs)] text-[var(--fg)]">When its permissions were last used was not read, so unused access cannot be pointed out.</p>}
                {data.suggestions.length === 0 && data.lastUsedKnown && <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">No suggestions: it uses the services it has.</p>}
                {data.suggestions.map((s) => {
                  const t = suggestionText(s);
                  return (
                    <Card key={s.kind} density="compact">
                      <h3 className="text-[var(--text-sm)] font-medium text-[var(--fg)]">{t.title}</h3>
                      <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">{t.description}</p>
                      <p className="break-words text-[var(--text-xs)] text-[var(--fg)]">{s.services.join(", ")}</p>
                      {s.policy && (
                        <details>
                          <summary className="cursor-pointer text-[var(--text-xs)] text-[var(--fg)]">Proposed policy</summary>
                          <pre className="mt-1 max-h-80 overflow-auto text-[var(--text-xs)]" tabIndex={0}>{JSON.stringify(s.policy, null, 2)}</pre>
                        </details>
                      )}
                    </Card>
                  );
                })}
              </VStack>
            )}
          </Section>
          <Section title="What it can do" description="Worked out from its own policies, its groups and its permissions boundary. Policies on the resources themselves are in the security graph." spacing="sm">
            {data.services.length === 0 ? (
              <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">{i.unread.length > 0 ? "Not known: its policies were not all read." : "Its policies allow no actions."}</p>
            ) : <DataTable caption="Permissions by service" rows={data.services} columns={columns} getRowKey={(s) => s.service} />}
          </Section>
        </>
      )}
      <GraphCoverageNotes accounts={[data.account]} />
    </VStack>
  );
}
