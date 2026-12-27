"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import useSWRInfinite from "swr/infinite";
import { AuthorizingState, Badge, Button, DataTable, DateTime, EmptyState, ErrorState, FilterBar, FilterChip, NotAuthorizedState, PageHeader, Skeleton, VStack } from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { isDeniedError } from "@/lib/api/client";
import { API_SEVERITIES } from "@/lib/api/current-findings";
import { assignedLabel } from "@/lib/api/finding-ownership";
import {
  emptyKind, epssText, fetchVulnPage, PRIORITY_LABEL, priorityReason, vulnExportPath, vulnFilters, vulnPath,
  type PackageVulnerability, type VulnAccount, type VulnFilter, type VulnPage,
} from "@/lib/api/package-vulnerabilities";
import { useCloudAccounts } from "@/lib/data";
import { FindingDue } from "@/lib/product/FindingDue";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";
import { SeverityText } from "../findings/FindingState";
import { VulnerabilityFixDrawer } from "./VulnerabilityFixDrawer";

const INPUT = "rounded-[var(--radius-tight)] border border-[var(--border)] bg-transparent px-2 py-1 text-[var(--text-xs)]";
const DESCRIPTION = "Known weaknesses in installed packages, as Amazon Inspector reports them, the most urgent first.";
const PRIORITY_INTENT = { 1: "danger", 2: "warning", 3: "neutral" } as const;

export function VulnerabilitiesScreen() {
  const { role, isLoading } = useSession();
  if (isLoading) return <AuthorizingState />;
  if (!canDo(role, "viewCloudResources")) {
    return (
      <VStack gap="lg">
        <PageHeader title="Vulnerabilities" description={DESCRIPTION} />
        <NotAuthorizedState subject="vulnerabilities" askWho="an administrator" />
      </VStack>
    );
  }
  return <Vulnerabilities />;
}

function makeColumns(onInspectFix: (f: PackageVulnerability) => void): Column<PackageVulnerability>[] {
  return [
    {
      id: "id",
      header: "Vulnerability",
      mobile: "title",
      cell: (f) => (
        <VStack gap="xs" className="min-w-0">
          <Link href={`/dashboard/findings/${encodeURIComponent(f.id)}`} className="text-[var(--text-sm)] font-medium underline underline-offset-2">{f.vulnerability.id}</Link>
          <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">{priorityReason(f.vulnerability, f.severity)}</span>
        </VStack>
      ),
    },
    { id: "priority", header: "Priority", mobile: "status", cell: (f) => <Badge size="xs" intent={PRIORITY_INTENT[f.vulnerability.priority]}>{PRIORITY_LABEL[f.vulnerability.priority]}</Badge> },
    { id: "severity", header: "Severity", mobile: "supporting", cell: (f) => <SeverityText severity={f.severity} /> },
    {
      id: "epss",
      header: "EPSS",
      mobile: "supporting",
      cell: (f) => (
        <span className="text-[var(--text-xs)]" title="The chance that it is exploited in the next 30 days.">
          {epssText(f.vulnerability.epss)}
          {f.vulnerability.epss.as_of && <span className="block text-[var(--fg-muted)]"><DateTime value={f.vulnerability.epss.as_of} variant="relative" /></span>}
        </span>
      ),
    },
    {
      id: "packages",
      header: "Package",
      mobile: "supporting",
      cell: (f) => (
        <VStack gap="xs" className="min-w-0 break-words text-[var(--text-xs)]">
          {f.vulnerability.packages.length === 0 ? (
            <span className="text-[var(--fg-muted)]">Known after the next scan</span>
          ) : (
            f.vulnerability.packages.map((p, i) => (
              <span key={i}>{p.name} {p.installed || "(version unknown)"}: {p.fixed ? `fixed in ${p.fixed}` : "no fixed version known"}</span>
            ))
          )}
          <div>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={`Which version fixes ${f.vulnerability.id}?`}
              onClick={() => onInspectFix(f)}
            >
              Which version fixes this?
            </Button>
          </div>
        </VStack>
      ),
    },
    {
      id: "resource",
      header: "Resource",
      mobile: "supporting",
      cell: (f) => (
        <VStack gap="xs" className="min-w-0 break-words text-[var(--text-xs)]">
          <span>{f.resource.label}</span>
          <span className="text-[var(--fg-muted)]">{[f.resource.type, f.resource.region, f.account.ref].filter(Boolean).join(" · ")}</span>
        </VStack>
      ),
    },
    { id: "seen", header: "First seen", mobile: "supporting", cell: (f) => <DateTime value={f.firstSeenAt} variant="relative" /> },
    {
      id: "due",
      header: "Due",
      mobile: "supporting",
      cell: (f) => <span className="text-[var(--text-xs)]">{f.sla || f.ownership?.due_date ? <FindingDue ownership={f.ownership ?? null} sla={f.sla ?? null} /> : "No deadline"}</span>,
    },
    { id: "owner", header: "Owner", mobile: "supporting", cell: (f) => <span className="text-[var(--text-xs)]">{assignedLabel(f.assigned)}</span> },
  ];
}

function Vulnerabilities() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const names = useCloudAccounts();
  const [selectedFix, setSelectedFix] = React.useState<PackageVulnerability | null>(null);
  const filters = vulnFilters(params);
  const query = filters.toString();
  const get = (k: VulnFilter) => filters.get(k) ?? "";
  const set = (k: VulnFilter, v: string) => {
    const next = new URLSearchParams(query);
    if (v) next.set(k, v);
    else next.delete(k);
    router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
  };
  const list = useSWRInfinite<VulnPage, Error>(
    (_i, prev: VulnPage | null) => (prev && prev.next === null ? null : vulnPath(query, prev?.next ?? 0)),
    fetchVulnPage,
    { revalidateOnFocus: false, revalidateFirstPage: false, shouldRetryOnError: false },
  );
  const columns = React.useMemo(() => makeColumns((f) => setSelectedFix(f)), []);
  const pages = list.data ?? [];
  const first = pages[0];
  const rows = pages.flatMap((p) => p.vulnerabilities);
  const chip = (k: VulnFilter, value: string, label: string, count?: number) => (
    <FilterChip key={value} active={get(k) === value} onClick={() => set(k, value)} count={count}>{label}</FilterChip>
  );

  return (
    <VStack gap="lg">
      <PageHeader
        title="Vulnerabilities"
        description={DESCRIPTION}
        actions={first && first.total > 0 ? <a href={vulnExportPath(query)} download className="text-[var(--text-xs)] underline underline-offset-2">Download this list (CSV)</a> : undefined}
      />
      <VStack gap="sm">
        <FilterBar label="Priority">
          {chip("priority", "", "All")}
          {([1, 2, 3] as const).map((p) => chip("priority", String(p), PRIORITY_LABEL[p]))}
        </FilterBar>
        <FilterBar label="Severity">
          {chip("severity", "", "All")}
          {API_SEVERITIES.map((s) => chip("severity", s, s, first?.counts[s]))}
        </FilterBar>
        <FilterBar label="Work">
          {chip("owner", "", "Anyone")}
          {chip("owner", "me", "Assigned to me")}
          {chip("owner", "none", "Unassigned")}
          <FilterChip active={get("overdue") === "true"} onClick={() => set(kOr("overdue"), get("overdue") ? "" : "true")}>Overdue</FilterChip>
          <FilterChip active={get("status") === "fixed"} onClick={() => set("status", get("status") ? "" : "fixed")}>Fixed</FilterChip>
          {get("image") && <FilterChip active onClick={() => set("image", "")}>One container image (show all)</FilterChip>}
        </FilterBar>
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            set("q", String(new FormData(e.currentTarget).get("q") ?? "").trim());
          }}
        >
          <select aria-label="Account" value={get("cloud_account_id")} onChange={(e) => set("cloud_account_id", e.target.value)} className={INPUT}>
            <option value="">All accounts</option>
            {(names.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.alias} · {a.accountIdMasked}</option>)}
          </select>
          <input key={get("q")} name="q" aria-label="Search" placeholder="CVE or package" defaultValue={get("q")} maxLength={100} className={`${INPUT} min-w-[14rem]`} />
          <Button type="submit" size="sm" variant="ghost">Search</Button>
        </form>
      </VStack>

      {list.isLoading ? (
        <VStack gap="sm" aria-busy="true" aria-label="Loading vulnerabilities">
          {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
        </VStack>
      ) : !first ? (
        isDeniedError(list.error) ? (
          <ErrorState title="You do not have access to vulnerabilities" description="Your account is not allowed to see this. Ask an administrator if you need it." />
        ) : (
          <ErrorState
            title="We could not load the vulnerabilities"
            description="The request did not complete, so this does not mean that there are none."
            detail={list.error?.message}
            action={<Button variant="secondary" size="sm" onClick={() => void list.mutate()}>Try again</Button>}
          />
        )
      ) : (
        <VStack gap="md">
          <Coverage accounts={first.accounts} name={(a) => names.data?.find((n) => n.id === a.id)?.alias ?? (a.ref || "An account")} />
          {rows.length === 0 ? (
            <Empty kind={emptyKind(first.accounts, query !== "" && query !== `cloud_account_id=${get("cloud_account_id")}`)} />
          ) : (
            <DataTable caption="Package vulnerabilities" rows={rows} columns={columns} getRowKey={(f) => f.id} />
          )}
          <div className="flex items-center gap-3 text-[var(--text-xs)] text-[var(--fg-muted)]">
            {rows.length > 0 && <span>Showing {rows.length} of {first.total}</span>}
            {pages[pages.length - 1].next !== null && (
              <Button size="sm" variant="secondary" loading={list.isValidating} onClick={() => void list.setSize(list.size + 1)}>Load more</Button>
            )}
            {list.error && <span role="alert">The next page could not be loaded: {list.error.message}</span>}
          </div>
        </VStack>
      )}

      <VulnerabilityFixDrawer vulnerability={selectedFix} onClose={() => setSelectedFix(null)} />
    </VStack>
  );
}

const kOr = (k: VulnFilter): VulnFilter => k;

function Coverage({ accounts, name }: { accounts: VulnAccount[]; name: (a: VulnAccount) => string }) {
  const gaps = accounts.filter((a) => a.state !== "assessed");
  if (gaps.length === 0) return null;
  return (
    <section aria-label="Not assessed" className="rounded-[var(--radius-tight)] border border-[var(--border)] p-3 text-[var(--text-xs)]">
      <p className="text-[var(--text-sm)] text-[var(--fg)]">Vulnerabilities are not known, or not completely, for {gaps.length} of {accounts.length} accounts.</p>
      <ul className="mt-1 space-y-1 text-[var(--fg-muted)]">
        {gaps.map((a) => (
          <li key={a.id}>
            <Badge size="xs" intent="warning">{a.state === "partly" ? "Partly assessed" : "Not assessed"}</Badge> {name(a)}: {a.reasons.join(" ")}
          </li>
        ))}
      </ul>
    </section>
  );
}

const EMPTY = {
  no_accounts: { title: "No connected accounts", description: "Connect an AWS account and run a scan to see its vulnerabilities." },
  not_assessed: { title: "Not assessed", description: "Nothing is listed, but not every account was read. This does not mean that there are no vulnerabilities." },
  filtered: { title: "No vulnerabilities match these filters", description: "Every selected account was read. Change the filters to see more." },
  none: { title: "None found", description: "Every selected account was read, and Amazon Inspector reported no open package vulnerability." },
} as const;

function Empty({ kind }: { kind: keyof typeof EMPTY }) {
  return <EmptyState variant="bordered" {...EMPTY[kind]} />;
}
