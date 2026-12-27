"use client";

import Link from "next/link";
import {
  LICENSE_LIST_KEYS,
  LIST_LABEL,
  reasonText,
  verdictIntent,
  verdictLabel,
  type LicenseListKey,
  type LicensePolicy,
  type LicensePolicyErrorInfo,
  type SbomLicenseComponent,
  type SbomLicensesPage,
} from "@/lib/api/code-licenses";
import { Badge, Card, DataTable, DateTime, EmptyState, VStack } from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";

/**
 * Pure display views for licence rules and SBOM licence results.
 * All text from the API is rendered as plain text (never HTML).
 * Unknown verdicts and off policies are never shown as allowed.
 */

const MUTED = "text-[var(--text-xs)] text-[var(--fg-muted)]";
const LABEL = "text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]";

export function LicensePolicySummary({ policy }: { policy: LicensePolicy }) {
  return (
    <Card>
      <VStack gap="sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[var(--text-sm)] font-medium text-[var(--fg)]">Current status</span>
          <Badge size="xs" intent={policy.active ? "info" : "neutral"}>
            {policy.active ? "Active" : "Off"}
          </Badge>
        </div>
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="min-w-0">
            <dt className={LABEL}>Version</dt>
            <dd className="text-[var(--text-sm)] tabular-nums text-[var(--fg)]">
              {policy.version === 0 ? "Version 0 (not saved yet)" : `Version ${policy.version}`}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className={LABEL}>Changed by</dt>
            <dd className="break-all text-[var(--text-sm)] text-[var(--fg)]">
              {policy.updated_by || "Not changed yet"}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className={LABEL}>Changed</dt>
            <dd className="text-[var(--text-sm)] text-[var(--fg)]">
              <DateTime value={policy.updated_at} variant="both" fallback="Not changed yet" />
            </dd>
          </div>
        </dl>
        {!policy.active && (
          <p className={MUTED}>
            All three lists are empty, so licence rules are off. Every component licence is shown as unknown, never as allowed.
          </p>
        )}
      </VStack>
    </Card>
  );
}

export function LicensePolicyReadOnly({ policy }: { policy: LicensePolicy }) {
  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
      {LICENSE_LIST_KEYS.map((key) => {
        const items = policy[key];
        return (
          <Card key={key}>
            <VStack gap="xs">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[var(--text-sm)] font-medium text-[var(--fg)]">{LIST_LABEL[key]}</h2>
                <span className="text-[var(--text-xs)] tabular-nums text-[var(--fg-muted)]">{items.length}</span>
              </div>
              {items.length === 0 ? (
                <p className={MUTED}>None</p>
              ) : (
                <ul className="space-y-1 text-[var(--text-xs)] text-[var(--fg)]">
                  {items.map((id) => (
                    <li key={`${key}:${id}`} className="break-all font-mono">
                      {id}
                    </li>
                  ))}
                </ul>
              )}
            </VStack>
          </Card>
        );
      })}
    </div>
  );
}

export function RefusedLicenseIdsAlert({ info }: { info: LicensePolicyErrorInfo }) {
  return (
    <div
      role="alert"
      className="rounded-[var(--radius)] border border-[var(--status-danger)] bg-[var(--surface-raised)] p-3 text-[var(--text-xs)] text-[var(--fg)]"
    >
      <p className="font-medium text-[var(--status-danger)]">{info.message}</p>
      {info.refused.length > 0 && (
        <ul className="mt-2 list-disc space-y-1 pl-5">
          {info.refused.map((item) => {
            const where = item.lists.map((k: LicenseListKey) => LIST_LABEL[k]).join(" and ");
            const why =
              item.issue === "reserved"
                ? "reserved keyword"
                : item.issue === "overlap"
                  ? "appears in more than one list"
                  : "invalid SPDX identifier";
            return (
              <li key={`${item.lists.join("-")}:${item.id}`} className="break-all">
                <span className="font-mono font-medium">{item.id}</span> — {why} ({where})
              </li>
            );
          })}
        </ul>
      )}
      {info.overflowLists.length > 0 && (
        <p className="mt-2">
          Too many identifiers in: {info.overflowLists.map((k) => LIST_LABEL[k]).join(", ")}.
        </p>
      )}
      {info.mfaRequired && (
        <p className="mt-2">
          <Link href="/dashboard/account/security" className="underline">
            Open Account security
          </Link>
        </p>
      )}
    </div>
  );
}

export function SbomPolicyStatusNote({ data }: { data: Pick<SbomLicensesPage, "policy_active" | "status" | "policy_version" | "unread"> }) {
  const off = !data.policy_active || data.status === "off";
  return (
    <VStack gap="xs">
      {off ? (
        <Card variant="warning" density="compact">
          <p className="text-[var(--text-sm)] text-[var(--fg)]">
            No licence rules are set. Every licence is shown as unknown, never as allowed.{" "}
            <Link href="/dashboard/code-security/licenses" className="underline">
              Licence rules
            </Link>
          </p>
        </Card>
      ) : (
        <p className={MUTED}>
          Checked against licence rules version {data.policy_version}.{" "}
          <Link href="/dashboard/code-security/licenses" className="underline">
            View licence rules
          </Link>
        </p>
      )}
      {data.unread > 0 && (
        <p role="note" className={MUTED}>
          {data.unread} {data.unread === 1 ? "entry" : "entries"} in this component list could not be read, so these counts are not complete.
        </p>
      )}
    </VStack>
  );
}

export function SbomLicenseCounts({ data }: { data: Pick<SbomLicensesPage, "total" | "counts"> }) {
  const cards: Array<{ label: string; value: number; valueClass: string }> = [
    { label: "Total", value: data.total, valueClass: "text-[var(--fg)]" },
    { label: "Allowed", value: data.counts.allowed, valueClass: "text-[var(--status-success)]" },
    { label: "Forbidden", value: data.counts.forbidden, valueClass: "text-[var(--status-danger)]" },
    { label: "Needs review", value: data.counts.review, valueClass: "text-[var(--status-warning)]" },
    { label: "Unknown", value: data.counts.unknown, valueClass: "text-[var(--fg-muted)]" },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-5" aria-label="Licence counts for the whole component list">
      {cards.map((c) => (
        <Card key={c.label} density="compact">
          <p className={LABEL}>{c.label}</p>
          <p className={`mt-1 text-[var(--text-xl)] font-semibold tabular-nums ${c.valueClass}`}>{c.value}</p>
        </Card>
      ))}
    </div>
  );
}

const licenseColumns: Column<SbomLicenseComponent>[] = [
  {
    id: "component",
    header: "Component",
    mobile: "title",
    cell: (c) => (
      <VStack gap="xs" className="min-w-0">
        <span className="break-all text-[var(--text-sm)] font-medium text-[var(--fg)]">{c.name}</span>
        {(c.ecosystem || c.type) && <span className={MUTED}>{c.ecosystem || c.type}</span>}
      </VStack>
    ),
  },
  {
    id: "version",
    header: "Version",
    mobile: "supporting",
    cell: (c) => <span className="break-all text-[var(--text-xs)] text-[var(--fg)]">{c.version || "Not stated"}</span>,
  },
  {
    id: "license",
    header: "Licence",
    mobile: "supporting",
    cell: (c) => <span className="break-words text-[var(--text-xs)] text-[var(--fg)]">{c.license || "Not stated"}</span>,
  },
  {
    id: "result",
    header: "Result",
    mobile: "status",
    cell: (c) => (
      <VStack gap="xs" className="min-w-0">
        <div>
          <Badge size="xs" intent={verdictIntent(c.verdict)}>
            {verdictLabel(c.verdict)}
          </Badge>
        </div>
        <span className={`break-words ${MUTED}`}>{reasonText(c.reason)}</span>
      </VStack>
    ),
  },
];

export function SbomLicensesTableView({
  components,
  filtered,
  loading,
}: {
  components: SbomLicenseComponent[];
  filtered: boolean;
  loading?: boolean;
}) {
  return (
    <DataTable
      caption="Component licences"
      rows={components}
      columns={licenseColumns}
      getRowKey={(c) => `${c.seq}|${c.name}|${c.version}`}
      loading={loading}
      empty={
        <EmptyState
          variant="bordered"
          title={filtered ? "No components match this result" : "No components in this list"}
          description={filtered ? "Choose another result filter to see the rest of the list." : "This component list has no readable components."}
        />
      }
    />
  );
}
