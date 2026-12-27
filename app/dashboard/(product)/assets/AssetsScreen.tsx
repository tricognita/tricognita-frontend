"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import useSWRInfinite from "swr/infinite";
import { AuthorizingState, Badge, Button, DataTable, DateTime, EmptyState, ErrorState, FilterBar, FilterChip, HStack, NotAuthorizedState, PageHeader, Skeleton, VStack } from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { isDeniedError } from "@/lib/api/client";
import {
  ASSET_STATES, ASSET_STATE_LABEL, ASSET_STATE_MEANING, accountNote, assetsPath, emptyText, fetchAssets,
  type Asset, type AssetState, type AssetsPage,
} from "@/lib/api/assets";
import { useCloudAccounts } from "@/lib/data";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";

const INPUT = "rounded-[var(--radius-tight)] border border-[var(--border)] bg-transparent px-2 py-1 text-[var(--text-xs)]";

/** Every asset the scans recorded, with whether it is still there. Filters live in the URL so a view can be shared. */
export function AssetsScreen() {
  const { role, isLoading } = useSession();
  if (isLoading) return <AuthorizingState />;
  if (!canDo(role, "viewCloudResources")) {
    return (
      <VStack gap="lg">
        <PageHeader title="Assets" description="Resources recorded by scans of your connected cloud accounts." />
        <NotAuthorizedState subject="assets" askWho="an administrator" />
      </VStack>
    );
  }
  return <AssetsList mayAssign={canDo(role, "manageExceptions")} />;
}

function AssetsList({ mayAssign }: { mayAssign: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const rawState = params.get("state");
  const state = ASSET_STATES.includes(rawState as AssetState) ? (rawState as AssetState) : null;
  const account = params.get("account") ?? "";
  const q = (params.get("q") ?? "").trim();
  const filtered = !!(state || account || q);

  // Two changes can happen before the URL updates: build each on the last.
  const latest = React.useRef(params.toString());
  React.useEffect(() => {
    latest.current = params.toString();
  }, [params]);
  const set = (key: string, value: string | null) => {
    const next = new URLSearchParams(latest.current);
    if (value) next.set(key, value);
    else next.delete(key);
    latest.current = next.toString();
    router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
  };

  const clear = () => {
    latest.current = "";
    router.replace(pathname, { scroll: false });
  };

  const names = useCloudAccounts();
  const list = useSWRInfinite<AssetsPage, Error>(
    (_i, prev: AssetsPage | null) => (prev && !prev.next ? null : assetsPath({ state, account, q }, prev?.next ?? null)),
    fetchAssets,
    { revalidateOnFocus: false, revalidateFirstPage: false, shouldRetryOnError: false },
  );
  const pages = list.data ?? [];
  const rows = pages.flatMap((p) => p.assets);
  const accounts = pages[0]?.accounts ?? [];
  const hasMore = !!pages[pages.length - 1]?.next;
  const nameOf = (id: string, ref: string) => names.data?.find((a) => a.id === id)?.alias || ref || "Cloud account";
  const notes = accounts
    .filter((a) => !account || a.id === account)
    .flatMap((a) => (accountNote(a) ? [{ id: a.id, name: nameOf(a.id, a.ref), note: accountNote(a) }] : []));

  const columns: Column<Asset>[] = [
    {
      id: "name",
      header: "Asset",
      mobile: "title",
      cell: (a) => (
        <VStack gap="xs" className="min-w-0">
          <span className="break-words text-[var(--text-sm)] font-medium text-[var(--fg)]">{a.name || "Unnamed"}</span>
          <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">{a.type}</span>
        </VStack>
      ),
    },
    {
      id: "state",
      header: "State",
      mobile: "status",
      cell: (a) => (
        <Badge size="xs" intent={a.state === "not_confirmed" ? "warning" : a.state === "present" ? "info" : "neutral"} title={ASSET_STATE_MEANING[a.state]}>
          {ASSET_STATE_LABEL[a.state]}
        </Badge>
      ),
    },
    { id: "account", header: "Account", mobile: "supporting", cell: (a) => nameOf(a.accountId, a.accountRef) },
    { id: "region", header: "Region", mobile: "supporting", cell: (a) => a.region || "Not reported" },
    {
      id: "seen",
      header: "Last seen",
      mobile: "supporting",
      cell: (a) => (
        <VStack gap="xs" className="text-[var(--text-xs)]">
          <DateTime value={a.lastSeenAt} variant="relative" />
          {a.notFoundAt && <span className="text-[var(--fg-muted)]">Not found <DateTime value={a.notFoundAt} variant="relative" /></span>}
        </VStack>
      ),
    },
    ...(mayAssign
      ? [{
          id: "owner",
          header: "Owner",
          mobile: "supporting" as const,
          cell: (a: Asset) => <Link className="text-[var(--text-xs)] underline" href={`/dashboard/ownership?${new URLSearchParams({ asset: a.id, name: a.name })}`}>Set owner</Link>,
        }]
      : []),
  ];

  const empty = emptyText(accounts, filtered);

  return (
    <VStack gap="lg">
      <PageHeader
        title="Assets"
        description="Resources recorded by scans of your connected cloud accounts, and whether the latest scans still found them."
        actions={
          <HStack gap="sm" align="center">
            <Link href={`${pathname}/changes${account ? `?account=${account}` : ""}`} className="text-[var(--text-xs)] underline underline-offset-2">Changes between scans</Link>
            {filtered && <Button variant="ghost" size="sm" onClick={clear}>Clear filters</Button>}
            {list.data && <Button variant="ghost" size="sm" onClick={() => void list.mutate()}>Refresh</Button>}
          </HStack>
        }
      />

      <VStack gap="sm">
        <FilterBar label="State">
          <FilterChip active={!state} onClick={() => set("state", null)}>All</FilterChip>
          {ASSET_STATES.map((s) => (
            <FilterChip key={s} active={state === s} title={ASSET_STATE_MEANING[s]} onClick={() => set("state", s)}>
              {ASSET_STATE_LABEL[s]}
            </FilterChip>
          ))}
        </FilterBar>
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            set("q", String(new FormData(e.currentTarget).get("q") ?? "").trim() || null);
          }}
        >
          <select aria-label="Account" value={account} onChange={(e) => set("account", e.target.value || null)} className={INPUT}>
            <option value="">All accounts</option>
            {(names.data ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.alias} · {a.accountIdMasked}
              </option>
            ))}
            {account && !names.data?.some((a) => a.id === account) && (
              <option value={account}>{accounts.find((a) => a.id === account)?.ref || "Selected account"}</option>
            )}
          </select>
          <input key={q} name="q" aria-label="Search" placeholder="Search name or id" defaultValue={q} maxLength={100} className={`${INPUT} min-w-[14rem]`} />
          <Button type="submit" size="sm" variant="ghost">Search</Button>
        </form>
      </VStack>

      {notes.length > 0 && (
        <ul aria-label="Scan coverage" className="space-y-1 text-[var(--text-xs)] text-[var(--fg-muted)]">
          {notes.map((n) => (
            <li key={n.id}><span className="font-medium text-[var(--fg)]">{n.name}:</span> {n.note}</li>
          ))}
        </ul>
      )}

      {list.isLoading ? (
        <VStack gap="sm" aria-busy="true" aria-label="Loading assets">
          {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
        </VStack>
      ) : isDeniedError(list.error) ? (
        <ErrorState title="You do not have access to assets" description="Your account is not allowed to see this. Ask an administrator if you need it." />
      ) : list.error && rows.length === 0 ? (
        <ErrorState
          title="We could not load your assets"
          description="The request did not complete, so this is not an empty list. Nothing in your cloud changed."
          detail={list.error.message}
          action={<Button variant="secondary" size="sm" onClick={() => void list.mutate()}>Try again</Button>}
        />
      ) : rows.length === 0 && !hasMore ? (
        <EmptyState variant="bordered" title={empty.title} description={empty.description} />
      ) : (
        <VStack gap="sm">
          <DataTable caption="Assets" rows={rows} columns={columns} getRowKey={(a) => a.id} />
          <HStack gap="sm" align="center">
            <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">Showing {rows.length} of {pages[0].total}</span>
            {hasMore && (
              <Button size="sm" variant="secondary" loading={list.isValidating} onClick={() => void list.setSize(pages.length + 1)}>
                Load more
              </Button>
            )}
          </HStack>
          {list.error && (
            <p role="alert" className="break-words text-[var(--text-xs)] text-[var(--fg)]">
              The list could not be updated, so it may be out of date or incomplete. {list.error.message}
            </p>
          )}
        </VStack>
      )}
    </VStack>
  );
}
