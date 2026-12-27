"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import useSWRInfinite from "swr/infinite";
import { AuthorizingState, Badge, Button, DataTable, DateTime, EmptyState, ErrorState, NotAuthorizedState, PageHeader, Skeleton, VStack } from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { isDeniedError } from "@/lib/api/client";
import {
  accountText, allRead, CONTAINERS_PATH, containersPath, fetchContainers, fetchImageContainers, gapText, unscannedText, vulnCountText,
  type ContainerAccount, type ContainerImage, type ContainersPage, type ImageContainers,
} from "@/lib/api/containers";
import { useCloudAccounts } from "@/lib/data";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";

const INPUT = "rounded-[var(--radius-tight)] border border-[var(--border)] bg-transparent px-2 py-1 text-[var(--text-xs)]";
const LINK = "underline underline-offset-2";
const DESCRIPTION = "The images that run in your containers, as the latest scans found them, with their known vulnerabilities.";
const SWR = { revalidateOnFocus: false, revalidateFirstPage: false, shouldRetryOnError: false };

export function ContainersScreen() {
  const { role, isLoading } = useSession();
  if (isLoading) return <AuthorizingState />;
  if (!canDo(role, "viewCloudResources")) {
    return (
      <VStack gap="lg">
        <PageHeader title="Containers" description={DESCRIPTION} />
        <NotAuthorizedState subject="containers" askWho="an administrator" />
      </VStack>
    );
  }
  return <Containers />;
}

function Containers() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const names = useCloudAccounts();
  const account = params.get("account") ?? "";
  const q = (params.get("q") ?? "").trim();
  const [open, setOpen] = React.useState<string | null>(null);
  const set = (values: Record<string, string>) => {
    const next = new URLSearchParams(Object.entries({ account, q, ...values }).filter(([, v]) => v));
    router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
  };
  const list = useSWRInfinite<ContainersPage, Error>(
    (_i, prev: ContainersPage | null) => (prev && prev.next === null ? null : containersPath(account, q, prev?.next ?? 0)),
    fetchContainers,
    SWR,
  );
  const pages = list.data ?? [];
  const first = pages[0];
  const rows = pages.flatMap((p) => p.images);

  const columns: Column<ContainerImage>[] = [
    {
      id: "image",
      header: "Image",
      mobile: "title",
      cell: (x) => (
        <VStack gap="xs" className="min-w-0 break-all">
          <span className="text-[var(--text-sm)] font-medium text-[var(--fg)]">{x.image}</span>
          <span className="font-mono text-[var(--text-xs)] text-[var(--fg-muted)]" title={x.digest || undefined}>{x.digest ? x.digest.slice(0, 19) : "Digest not reported"}</span>
        </VStack>
      ),
    },
    {
      id: "vulnerabilities",
      header: "Vulnerabilities",
      mobile: "status",
      cell: (x) => (
        <VStack gap="xs" className="text-[var(--text-xs)]">
          {vulnCountText(x.vulnerabilities) === "Not assessed" ? <Badge size="xs" intent="warning">Not assessed</Badge> : <span>{vulnCountText(x.vulnerabilities)}</span>}
          {!x.vulnerabilities.assessed && <span className="text-[var(--fg-muted)]">{unscannedText(x.vulnerabilities.reason)}</span>}
          {Object.values(x.vulnerabilities.counts).some((n) => n > 0) && <Link href={`/dashboard/vulnerabilities?image=${x.id}`} className={LINK}>Show them</Link>}
        </VStack>
      ),
    },
    {
      id: "posture",
      header: "Settings",
      mobile: "supporting",
      cell: (x) => (
        <VStack gap="xs" className="min-w-0 break-words text-[var(--text-xs)]">
          {x.posture.items.map((f) => <Link key={f.id} href={`/dashboard/findings/${encodeURIComponent(f.id)}`} className={LINK}>{f.title}</Link>)}
          {x.posture.total > x.posture.items.length && <span className="text-[var(--fg-muted)]">and {x.posture.total - x.posture.items.length} more</span>}
          {x.posture.total === 0 && (x.posture.assessed ? <span>No open findings</span> : <Badge size="xs" intent="warning">Not assessed</Badge>)}
        </VStack>
      ),
    },
    { id: "registry", header: "Registry", mobile: "supporting", cell: (x) => <span className="break-all text-[var(--text-xs)]">{x.registry}</span> },
    {
      id: "running",
      header: "Running",
      mobile: "supporting",
      cell: (x) => (
        <VStack gap="xs" className="text-[var(--text-xs)]">
          <span>{x.running} in {x.clusters.join(", ")}</span>
          <button type="button" className={`${LINK} text-left`} aria-expanded={open === x.id} onClick={() => setOpen(open === x.id ? null : x.id)}>
            {open === x.id ? "Hide where it runs" : "Show where it runs"}
          </button>
          {open === x.id && <Where id={x.id} />}
        </VStack>
      ),
    },
    { id: "seen", header: "Last seen", mobile: "supporting", cell: (x) => <DateTime value={x.last_seen_at} variant="relative" /> },
  ];

  return (
    <VStack gap="lg">
      <PageHeader title="Containers" description={DESCRIPTION} />
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          set({ q: String(new FormData(e.currentTarget).get("q") ?? "").trim() });
        }}
      >
        <select aria-label="Account" value={account} onChange={(e) => set({ account: e.target.value })} className={INPUT}>
          <option value="">All accounts</option>
          {(names.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.alias} · {a.accountIdMasked}</option>)}
        </select>
        <input key={q} name="q" aria-label="Search" placeholder="Image or digest" defaultValue={q} maxLength={200} className={`${INPUT} min-w-[14rem]`} />
        <Button type="submit" size="sm" variant="ghost">Search</Button>
      </form>

      {list.isLoading ? (
        <VStack gap="sm" aria-busy="true" aria-label="Loading container images">
          {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
        </VStack>
      ) : !first ? (
        isDeniedError(list.error) ? (
          <ErrorState title="You do not have access to containers" description="Your account is not allowed to see this. Ask an administrator if you need it." />
        ) : (
          <ErrorState
            title="We could not load the container images"
            description="The request did not complete, so this does not mean that nothing runs."
            detail={list.error?.message}
            action={<Button variant="secondary" size="sm" onClick={() => void list.mutate()}>Try again</Button>}
          />
        )
      ) : (
        <VStack gap="md">
          <NotRead accounts={first.accounts} name={(a) => names.data?.find((n) => n.id === a.id)?.alias ?? (a.ref || "An account")} />
          {rows.length > 0 ? (
            <DataTable caption="Running container images" rows={rows} columns={columns} getRowKey={(x) => x.id} />
          ) : first.accounts.length === 0 ? (
            <EmptyState variant="bordered" title="No AWS accounts to look at" description="Connect an AWS account and run a scan to see the images that run in it." />
          ) : q ? (
            <EmptyState variant="bordered" title="No image matches this search" description="Search for another part of the image name or its digest." />
          ) : allRead(first.accounts) ? (
            <EmptyState variant="bordered" title="No running containers" description="Every cluster was read, and none runs a container." />
          ) : (
            <EmptyState variant="bordered" title="Not assessed" description="Nothing is listed, but not everything was read. This does not mean that no container runs." />
          )}
          <div className="flex items-center gap-3 text-[var(--text-xs)] text-[var(--fg-muted)]">
            {pages[pages.length - 1].next !== null && (
              <Button size="sm" variant="secondary" loading={list.isValidating} onClick={() => void list.setSize(list.size + 1)}>Load more</Button>
            )}
            {list.error && <span role="alert">The next page could not be loaded: {list.error.message}</span>}
          </div>
        </VStack>
      )}
    </VStack>
  );
}

/** The clusters and services that run one image. */
function Where({ id }: { id: string }) {
  const { data, error, isLoading } = useSWR<ImageContainers, Error>(`${CONTAINERS_PATH}/${id}?limit=50`, fetchImageContainers, SWR);
  if (isLoading) return <Skeleton className="h-8 w-full" />;
  if (!data) return <span role="alert">We could not load where this image runs: {error?.message}</span>;
  return (
    <ul className="space-y-1">
      {data.containers.map((c) => (
        <li key={`${c.task}-${c.name}`} className="break-all">
          {c.cluster}{c.service ? ` / ${c.service}` : " / no service"}: {c.name}, task {c.task}, {c.region}, since <DateTime value={c.first_seen_at} variant="relative" />
        </li>
      ))}
      {data.total > data.containers.length && <li className="text-[var(--fg-muted)]">and {data.total - data.containers.length} more</li>}
    </ul>
  );
}

function NotRead({ accounts, name }: { accounts: ContainerAccount[]; name: (a: ContainerAccount) => string }) {
  if (allRead(accounts)) return null;
  return (
    <section aria-label="Not assessed" className="rounded-[var(--radius-tight)] border border-[var(--border)] p-3 text-[var(--text-xs)]">
      <p className="text-[var(--text-sm)] text-[var(--fg)]">Not everything could be read. Containers that run there may be missing below, or be out of date.</p>
      <ul className="mt-1 space-y-1 text-[var(--fg-muted)]">
        {accounts.flatMap((a) => [accountText(a), ...a.gaps.map(gapText)].filter(Boolean).map((text, i) => (
          <li key={`${a.id}-${i}`}><Badge size="xs" intent="warning">Not assessed</Badge> {name(a)}: {text}</li>
        )))}
      </ul>
    </section>
  );
}
