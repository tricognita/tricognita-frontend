"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import useSWRInfinite from "swr/infinite";
import { AuthorizingState, Badge, Button, DataTable, DateTime, EmptyState, ErrorState, FilterBar, FilterChip, HStack, NotAuthorizedState, PageHeader, Skeleton, VStack } from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { formatAbsolute } from "@/lib/ui/DateTime";
import { isDeniedError } from "@/lib/api/client";
import { ASSET_STATE_LABEL, ASSET_STATE_MEANING } from "@/lib/api/assets";
import {
  CHANGE_KINDS, CHANGE_LABEL, CHANGE_MEANING, changesPath, detailText, fetchChanges, fetchInventoryAt, fetchScans, inventoryAtPath,
  pickScans, scanNote, scansPath, unsureText,
  type ChangeKind, type ChangesPage, type InventoryAtPage, type InventoryChange, type InventoryScan,
} from "@/lib/api/inventory-changes";
import { useCloudAccounts } from "@/lib/data";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";
import { ChangeWhoDrawer } from "./ChangeWhoDrawer";

const INPUT = "rounded-[var(--radius-tight)] border border-[var(--border)] bg-transparent px-2 py-1 text-[var(--text-xs)]";
const DESCRIPTION = "What two scans of the same account found differently. What a scan could not read is listed as unknown, never as removed.";
const SWR = { revalidateOnFocus: false, revalidateFirstPage: false, shouldRetryOnError: false };
const INTENT = { added: "info", removed: "neutral", changed: "info", unsure: "warning" } as const;

export function InventoryChangesScreen() {
  const { role, isLoading } = useSession();
  if (isLoading) return <AuthorizingState />;
  if (!canDo(role, "viewCloudResources")) {
    return (
      <VStack gap="lg">
        <PageHeader title="Asset changes" description={DESCRIPTION} />
        <NotAuthorizedState subject="assets" askWho="an administrator" />
      </VStack>
    );
  }
  return <Changes />;
}

const Loading = ({ label }: { label: string }) => (
  <VStack gap="sm" aria-busy="true" aria-label={label}>
    {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
  </VStack>
);

const Failed = ({ error, retry }: { error: Error; retry: () => void }) =>
  isDeniedError(error) ? (
    <ErrorState title="You do not have access to assets" description="Your account is not allowed to see this. Ask an administrator if you need it." />
  ) : (
    <ErrorState
      title="We could not load the asset changes"
      description="The request did not complete, so this does not mean that nothing changed."
      detail={error.message}
      action={<Button variant="secondary" size="sm" onClick={retry}>Try again</Button>}
    />
  );

function Changes() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const names = useCloudAccounts();
  const account = params.get("account") || names.data?.[0]?.id || "";
  const rawKind = params.get("kind");
  const kind = CHANGE_KINDS.includes(rawKind as ChangeKind) ? (rawKind as ChangeKind) : null;
  const set = (values: Record<string, string>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(values)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
  };

  const scans = useSWR<InventoryScan[], Error>(account ? scansPath(account) : null, fetchScans, SWR);
  const pair = pickScans(scans.data ?? [], params.get("from") ?? "", params.get("to") ?? "");
  const all = params.get("view") === "all";

  return (
    <VStack gap="lg">
      <PageHeader
        title="Asset changes"
        description={DESCRIPTION}
        actions={<Link href="/dashboard/assets" className="text-[var(--text-xs)] underline underline-offset-2">All assets</Link>}
      />
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Account" value={account} onChange={(e) => set({ account: e.target.value, from: "", to: "" })} className={INPUT}>
          {!account && <option value="">Choose an account</option>}
          {(names.data ?? []).map((a) => (
            <option key={a.id} value={a.id}>{a.alias} · {a.accountIdMasked}</option>
          ))}
          {account && !names.data?.some((a) => a.id === account) && <option value={account}>Selected account</option>}
        </select>
        {pair && (
          <>
            <ScanSelect label="Earlier scan" scans={scans.data!.slice(scans.data!.indexOf(pair[1]) + 1)} value={pair[0].id} onChange={(from) => set({ from, to: pair[1].id })} />
            <ScanSelect label="Later scan" scans={scans.data!.slice(0, -1)} value={pair[1].id} onChange={(to) => set({ from: pair[0].id, to })} />
          </>
        )}
      </div>

      {names.error ? (
        <Failed error={names.error} retry={() => window.location.reload()} />
      ) : names.isLoading || scans.isLoading ? (
        <Loading label="Loading recorded scans" />
      ) : !account ? (
        <EmptyState variant="bordered" title="No connected accounts" description="Connect a cloud account and scan it twice to see what changed." />
      ) : scans.error ? (
        <Failed error={scans.error} retry={() => void scans.mutate()} />
      ) : !pair ? (
        <EmptyState
          variant="bordered"
          title={scans.data?.length ? "Only one scan is recorded" : "No scans are recorded yet"}
          description="Changes appear after two completed scans of this account. Scans made before this page existed are not included."
        />
      ) : (
        <VStack gap="md">
          <ul aria-label="Scan coverage" className="space-y-1 text-[var(--text-xs)] text-[var(--fg-muted)]">
            {pair.map((s, i) => {
              const note = scanNote(s);
              return note && <li key={s.id}>About the {i === 0 ? "earlier" : "later"} scan: {note}.</li>;
            })}
          </ul>
          <FilterBar label="Show">
            <FilterChip active={!all && !kind} onClick={() => set({ kind: "", view: "" })}>All changes</FilterChip>
            {CHANGE_KINDS.map((k) => (
              <FilterChip key={k} active={!all && kind === k} title={CHANGE_MEANING[k]} onClick={() => set({ kind: k, view: "" })}>{CHANGE_LABEL[k]}</FilterChip>
            ))}
            <FilterChip active={all} title="The assets as the later scan left them." onClick={() => set({ kind: "", view: "all" })}>Everything at the later scan</FilterChip>
          </FilterBar>
          {all ? <AtScan account={account} scan={pair[1]} /> : <ChangeList account={account} from={pair[0]} to={pair[1]} kind={kind} />}
        </VStack>
      )}
    </VStack>
  );
}

function ScanSelect({ label, scans, value, onChange }: { label: string; scans: InventoryScan[]; value: string; onChange: (id: string) => void }) {
  return (
    <label className="flex items-center gap-1 text-[var(--text-xs)] text-[var(--fg-muted)]">
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)} className={INPUT}>
        {scans.map((s) => <option key={s.id} value={s.id}>{formatAbsolute(s.at)}{scanNote(s) ? " (incomplete)" : ""}</option>)}
      </select>
    </label>
  );
}

const nameCell = (a: { name: string; type: string }) => (
  <VStack gap="xs" className="min-w-0">
    <span className="break-words text-[var(--text-sm)] font-medium text-[var(--fg)]">{a.name}</span>
    <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">{a.type}</span>
  </VStack>
);

function changeColumns(onOpenWho: (change: InventoryChange) => void): Column<InventoryChange>[] {
  return [
    { id: "name", header: "Asset", mobile: "title", cell: nameCell },
    { id: "kind", header: "Change", mobile: "status", cell: (c) => <Badge size="xs" intent={INTENT[c.kind]} title={CHANGE_MEANING[c.kind]}>{CHANGE_LABEL[c.kind]}</Badge> },
    { id: "region", header: "Region", mobile: "supporting", cell: (c) => c.region || "Not reported" },
    {
      id: "details",
      header: "Details",
      mobile: "supporting",
      cell: (c) => (
        <VStack gap="xs" className="min-w-0 break-words text-[var(--text-xs)]">
          {c.kind === "unsure" && <span>{unsureText(c.reason)}</span>}
          {c.details.map((d, i) => <span key={i}>{detailText(d)}</span>)}
          {c.detailsTotal > c.details.length && <span className="text-[var(--fg-muted)]">and {c.detailsTotal - c.details.length} more</span>}
        </VStack>
      ),
    },
    {
      id: "who",
      header: "Actions",
      mobile: "supporting",
      align: "right",
      cell: (c) => (
        <Button
          size="xs"
          variant="ghost"
          className="font-sans normal-case tracking-normal"
          aria-label={`Who changed this? (${c.name})`}
          onClick={() => onOpenWho(c)}
        >
          Who changed this?
        </Button>
      ),
    },
  ];
}

function ChangeList({ account, from, to, kind }: { account: string; from: InventoryScan; to: InventoryScan; kind: ChangeKind | null }) {
  const [whoChange, setWhoChange] = React.useState<InventoryChange | null>(null);
  React.useEffect(() => {
    setWhoChange(null);
  }, [account, from.id, to.id]);

  const columns = React.useMemo(() => changeColumns(setWhoChange), []);
  const list = useSWRInfinite<ChangesPage, Error>(
    (_i, prev: ChangesPage | null) => (prev && !prev.next ? null : changesPath(account, from.id, to.id, kind, prev?.next ?? null)),
    fetchChanges,
    SWR,
  );
  const pages = list.data ?? [];
  if (list.isLoading) return <Loading label="Loading asset changes" />;
  if (!pages[0]) return list.error ? <Failed error={list.error} retry={() => void list.mutate()} /> : null;
  const { counts } = pages[0];
  const rows = pages.flatMap((p) => p.changes);
  const total = kind ? counts[kind] : CHANGE_KINDS.reduce((n, k) => n + counts[k], 0);
  return (
    <VStack gap="sm">
      <p className="text-[var(--text-sm)] text-[var(--fg)]">
        <DateTime value={from.at} /> to <DateTime value={to.at} />: {CHANGE_KINDS.map((k) => `${counts[k]} ${CHANGE_LABEL[k].toLowerCase()}`).join(", ")}.
      </p>
      {rows.length === 0 ? (
        <EmptyState
          variant="bordered"
          title={kind ? "None of this kind" : "No differences"}
          description={counts.unsure > 0 ? "Some assets could not be compared. See Cannot tell." : "In what both scans read, nothing was different."}
        />
      ) : (
        <DataTable caption="Asset changes" rows={rows} columns={columns} getRowKey={(c) => c.id} />
      )}
      <More shown={rows.length} total={total} list={list} more={!!pages[pages.length - 1].next} />
      <ChangeWhoDrawer change={whoChange} account={account} from={from} to={to} onClose={() => setWhoChange(null)} />
    </VStack>
  );
}

const AT_COLUMNS: Column<InventoryAtPage["assets"][number]>[] = [
  { id: "name", header: "Asset", mobile: "title", cell: nameCell },
  { id: "state", header: "State then", mobile: "status", cell: (a) => <Badge size="xs" intent={a.state === "not_confirmed" ? "warning" : "info"} title={ASSET_STATE_MEANING[a.state]}>{ASSET_STATE_LABEL[a.state]}</Badge> },
  { id: "region", header: "Region", mobile: "supporting", cell: (a) => a.region || "Not reported" },
];

function AtScan({ account, scan }: { account: string; scan: InventoryScan }) {
  const list = useSWRInfinite<InventoryAtPage, Error>(
    (_i, prev: InventoryAtPage | null) => (prev && !prev.next ? null : inventoryAtPath(account, scan.id, prev?.next ?? null)),
    fetchInventoryAt,
    SWR,
  );
  const pages = list.data ?? [];
  if (list.isLoading) return <Loading label="Loading assets" />;
  if (!pages[0]) return list.error ? <Failed error={list.error} retry={() => void list.mutate()} /> : null;
  const rows = pages.flatMap((p) => p.assets);
  return (
    <VStack gap="sm">
      <p className="text-[var(--text-sm)] text-[var(--fg)]">Assets as the scan of <DateTime value={scan.at} /> left them: {scan.resources} present.</p>
      {rows.length === 0 ? (
        <EmptyState variant="bordered" title="No assets recorded" description={scanNote(scan) ? "The scan was incomplete, so this does not mean the account was empty." : "The scan found none."} />
      ) : (
        <DataTable caption="Assets at the later scan" rows={rows} columns={AT_COLUMNS} getRowKey={(a) => a.id} />
      )}
      <More shown={rows.length} list={list} more={!!pages[pages.length - 1].next} />
    </VStack>
  );
}

function More({ shown, total, more, list }: { shown: number; total?: number; more: boolean; list: { error?: Error; isValidating: boolean; size: number; setSize: (n: number) => unknown } }) {
  return (
    <>
      <HStack gap="sm" align="center">
        {shown > 0 && <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">Showing {shown}{total === undefined ? "" : ` of ${total}`}</span>}
        {more && <Button size="sm" variant="secondary" loading={list.isValidating} onClick={() => void list.setSize(list.size + 1)}>Load more</Button>}
      </HStack>
      {list.error && (
        <p role="alert" className="break-words text-[var(--text-xs)] text-[var(--fg)]">
          The list could not be updated, so it may be out of date or incomplete. {list.error.message}
        </p>
      )}
    </>
  );
}
