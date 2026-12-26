"use client";

import * as React from "react";
import Link from "next/link";
import useSWR from "swr";
import { Badge, Button, Card, DataTable, DateTime, EmptyState, ErrorState, Section, VStack } from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { isAbortError } from "@/lib/api/client";
import { PARTS_PATH, fetchAccountCoverage, fetchParts, partState, type AccountCoverage, type CoveredPart } from "@/lib/api/coverage";
import { useCloudAccounts } from "@/lib/data";
import { EngineLabel } from "../scans/ScanBits";
import { CloudLoading, CloudView } from "../_cloud/CloudView";

export function CoverageScreen() {
  return (
    <CloudView title="Coverage" description="What was checked in your connected accounts, what was not, and why." path={PARTS_PATH} fetcher={fetchParts}>
      {(parts) => (
        <>
          <Section title="By part" description="A part counts as assessed in an account only when every one of its checks gave a result there. Other clouds are not included here.">
            <DataTable caption="Coverage by part" rows={parts} columns={PART_COLUMNS} getRowKey={(p) => p.name} />
          </Section>
          <Accounts />
        </>
      )}
    </CloudView>
  );
}

const PART_COLUMNS: Column<CoveredPart>[] = [
  { id: "name", header: "Part", mobile: "title", cell: (p) => <span className="text-[var(--text-sm)] font-medium text-[var(--fg)]">{p.name}</span> },
  { id: "state", header: "Checked", mobile: "status", cell: (p) => <Badge intent={partState(p).intent}>{partState(p).label}</Badge> },
  { id: "from", header: "What it covers", mobile: "supporting", cell: (p) => p.from },
  { id: "asOf", header: "Oldest scan used", mobile: "supporting", cell: (p) => (p.asOf ? <DateTime value={p.asOf} variant="relative" /> : "None") },
];

function Accounts() {
  const accounts = useCloudAccounts();
  const ids = accounts.data?.map((a) => a.id).sort() ?? [];
  // Without the list of accounts the scans can still be shown, but accounts without a scan cannot be named.
  const ready = accounts.data !== undefined || Boolean(accounts.error);
  const list = useSWR(ready ? ["account-coverage", ids.join(",")] : null, () => fetchAccountCoverage(ids), { revalidateOnFocus: false, shouldRetryOnError: false });
  const nameOf = (r: AccountCoverage) => {
    const a = accounts.data?.find((x) => x.id === r.accountId);
    return a ? a.alias || a.accountIdMasked : accounts.data ? "A disconnected account" : "Name not available";
  };
  return (
    <Section title="By account" description="The latest completed scan of every connected account, with the reasons why checks gave no result.">
      <VStack gap="md">
        {accounts.error && (
          <p role="alert" className="text-[var(--text-xs)] text-[var(--fg)]">The list of connected accounts could not be loaded, so accounts that were never scanned may be missing here.</p>
        )}
        {list.data ? (
          list.data.rows.length === 0 ? (
            <EmptyState variant="bordered" title="No scans to show" description="Connect a cloud account and scan it to see what was checked." />
          ) : (
            <>
              {list.data.rows.map((r) => <AccountCard key={r.key} row={r} name={nameOf(r)} olderScans={list.data!.olderScans} />)}
            </>
          )
        ) : list.error && !isAbortError(list.error) ? (
          <ErrorState title="We could not load the scans" description="What was checked in each account is not known right now." detail={(list.error as Error).message}
            action={<Button variant="secondary" size="sm" onClick={() => void list.mutate().catch(() => {})}>Try again</Button>} />
        ) : (
          <CloudLoading />
        )}
      </VStack>
    </Section>
  );
}

function AccountCard({ row, name, olderScans }: { row: AccountCoverage; name: string; olderScans: boolean }) {
  const { scan, checks, laterFailure } = row;
  return (
    <Card>
      <VStack gap="sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="min-w-0 break-words text-[var(--text-sm)] font-medium text-[var(--fg)]">{name}</h3>
          {scan && checks ? (
            <Badge intent={checks.withResult === checks.total ? "success" : "warning"}>{`${checks.withResult} of ${checks.total} checks gave a result`}</Badge>
          ) : (
            <Badge intent="warning">{scan ? "Not known" : "Not assessed"}</Badge>
          )}
        </div>
        {scan ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[var(--text-xs)] text-[var(--fg-muted)]">
            <EngineLabel engine={scan.engine} version={scan.engineVersion} />
            {scan.finishedAt && <span>Finished <DateTime value={scan.finishedAt} variant="relative" /></span>}
            <Link className="underline" href={`/dashboard/scans/${encodeURIComponent(scan.id)}`} aria-label={`Open the scan of ${name}`}>Open the scan</Link>
          </div>
        ) : (
          <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">{olderScans ? "No completed scan among the latest 100 scans." : "No scan of this account has completed."}</p>
        )}
        {laterFailure && (
          <p className="text-[var(--text-xs)] text-[var(--fg)]">
            A {scan ? "later " : ""}scan failed <DateTime value={laterFailure.createdAt} variant="relative" />{scan ? ", so this result is older than the last attempt" : ""}.{" "}
            <Link className="underline" href={`/dashboard/scans/${encodeURIComponent(laterFailure.id)}`} aria-label={`Open the failed scan of ${name}`}>See why</Link>
          </p>
        )}
        {scan && !checks && <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">The record of its checks is empty or was not read here. Open the scan to see it.</p>}
        {checks && checks.reasons.length > 0 && (
          <details>
            <summary className="cursor-pointer text-[var(--text-xs)] text-[var(--fg)]">Why {checks.total - checks.withResult} {checks.total - checks.withResult === 1 ? "check" : "checks"} gave no result</summary>
            <ul className="mt-1 list-disc pl-5 text-[var(--text-xs)] text-[var(--fg-muted)]">
              {checks.reasons.map((x) => <li key={x.text} className="break-words">{x.checks}: {x.text}</li>)}
            </ul>
          </details>
        )}
      </VStack>
    </Card>
  );
}
