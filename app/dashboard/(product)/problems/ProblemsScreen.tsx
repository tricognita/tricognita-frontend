"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import useSWRInfinite from "swr/infinite";
import { AuthorizingState, Badge, Button, Card, DataTable, DateTime, EmptyState, ErrorState, FilterBar, FilterChip, HStack, NotAuthorizedState, PageHeader, Section, Skeleton, VStack } from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { roleMayCallApi } from "@/lib/api-authz";
import { isDeniedError } from "@/lib/api/client";
import {
  PROBLEM_SEVERITIES,
  PROBLEM_SOURCES,
  PROBLEMS_PATH,
  emptyProblemsText,
  fetchProblems,
  priorityNotKnownText,
  priorityReasonText,
  problemHref,
  problemSourceDisplay,
  problemSourceLabel,
  problemSourceReasonText,
  problemsPath,
  type Problem,
  type ProblemSourceState,
  type ProblemsPage,
} from "@/lib/api/problems";
import { customRoleAllows } from "@/lib/custom-roles";
import { useCloudAccounts } from "@/lib/data";
import { useSession } from "@/lib/use-session";
import { SeverityText } from "../findings/FindingState";

const DESCRIPTION = "Open problems from cloud checks, vulnerabilities, code, Kubernetes and threats in one list, most urgent first.";
const SELECT =
  "min-w-0 w-full rounded-[var(--radius-tight)] border border-[var(--border)] bg-transparent px-2.5 py-1.5 text-[var(--text-xs)] text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)] sm:w-48";
const LINK =
  "break-words rounded-sm text-[var(--text-sm)] font-medium text-[var(--fg)] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]";

export function ProblemsScreen() {
  const { role, customRole, isLoading } = useSession();
  if (isLoading) return <AuthorizingState />;
  const allowed =
    roleMayCallApi(role, PROBLEMS_PATH, "GET") && (!customRole || customRoleAllows(role ?? "", customRole, "GET", PROBLEMS_PATH));
  return (
    <VStack gap="lg">
      <PageHeader title="All problems" description={DESCRIPTION} />
      {allowed ? (
        <React.Suspense fallback={<Skeleton className="h-40 w-full" />}>
          <ProblemsList />
        </React.Suspense>
      ) : (
        <NotAuthorizedState subject="problems" askWho="an administrator" />
      )}
    </VStack>
  );
}

const oneOf = (allowed: readonly string[], raw: string | null) => {
  const v = raw?.toLowerCase() ?? "";
  return allowed.includes(v) ? v : null;
};

function ProblemsList() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const accounts = useCloudAccounts();

  const source = oneOf(PROBLEM_SOURCES, params.get("source"));
  const severity = oneOf(PROBLEM_SEVERITIES, params.get("severity"));
  const connectionId = params.get("connection_id")?.trim() || null;
  const filters = { source, severity, connectionId };
  const filtered = Boolean(source || severity || connectionId);

  const set = (key: "source" | "severity" | "connection_id", value: string | null) => {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
  };

  const list = useSWRInfinite<ProblemsPage, Error>(
    (_i, prev: ProblemsPage | null) => (prev && !prev.next_cursor ? null : problemsPath(filters, prev?.next_cursor ?? null)),
    fetchProblems,
    { revalidateOnFocus: false, revalidateFirstPage: false, shouldRetryOnError: false },
  );
  const pages = list.data ?? [];
  const first = pages[0];
  const rows = pages.flatMap((p) => p.problems);
  const hasMore = Boolean(pages[pages.length - 1]?.next_cursor);

  const accountName = (id: string) => {
    const a = accounts.data?.find((x) => x.id === id);
    return a ? a.alias || a.accountIdMasked : `Account ${id.slice(0, 8)}`;
  };

  const columns: Column<Problem>[] = [
    {
      id: "title",
      header: "Problem",
      mobile: "title",
      cell: (p) => {
        const href = problemHref(p);
        const title = p.title || p.rule_id || "Untitled problem";
        return (
          <VStack gap="xs" className="min-w-0">
            {href ? <Link href={href} className={LINK}>{title}</Link> : <span className="break-words text-[var(--text-sm)] font-medium text-[var(--fg)]">{title}</span>}
            <span className="break-words text-[var(--text-xs)] text-[var(--fg-muted)]">
              {problemSourceLabel(p.source)}
              {p.also_found_by && p.also_found_by.length > 0 && <> · also found by {p.also_found_by.map(problemSourceLabel).join(", ")}</>}
            </span>
            {p.simulated === true && <Badge intent="warning" size="xs">Simulated</Badge>}
          </VStack>
        );
      },
    },
    {
      id: "severity",
      header: "Severity",
      mobile: "status",
      cell: (p) => {
        const known = oneOf(PROBLEM_SEVERITIES, p.severity);
        return known ? <SeverityText severity={known as (typeof PROBLEM_SEVERITIES)[number]} /> : <Badge intent="neutral" size="xs">Not known</Badge>;
      },
    },
    {
      id: "why",
      header: "Why it is here",
      mobile: "supporting",
      cell: (p) => (
        <VStack gap="xs" className="min-w-0 text-[var(--text-xs)]">
          <span className="break-words text-[var(--fg)]">{p.priority.reasons.map(priorityReasonText).join(", ") || "No reason recorded"}</span>
          {p.priority.not_known.length > 0 && (
            <span className="break-words text-[var(--fg-muted)]">Not known: {p.priority.not_known.map(priorityNotKnownText).join(", ")}</span>
          )}
        </VStack>
      ),
    },
    {
      id: "where",
      header: "Where",
      mobile: "supporting",
      cell: (p) => (
        <VStack gap="xs" className="min-w-0 text-[var(--text-xs)]">
          <span className="break-all text-[var(--fg)]">{p.resource || "Not recorded"}</span>
          {p.connection_id && <span className="break-words text-[var(--fg-muted)]">{accountName(p.connection_id)}</span>}
        </VStack>
      ),
    },
    { id: "seen", header: "Last seen", mobile: "supporting", cell: (p) => <DateTime value={p.last_seen_at} variant="relative" /> },
  ];

  const empty = first ? emptyProblemsText(first, filters) : null;

  return (
    <VStack gap="lg">
      {first && <SourcesPanel sources={first.sources} />}
      <Section
        title="Open problems"
        description="The order comes from stored facts: severity first, then known attacks, internet exposure and access rights. A missing fact never lowers a problem."
        actions={
          <HStack gap="sm" align="center" wrap>
            {filtered && <Button variant="ghost" size="sm" onClick={() => router.replace(pathname, { scroll: false })}>Clear filters</Button>}
            {first && <Button variant="ghost" size="sm" onClick={() => void list.mutate()}>Refresh</Button>}
          </HStack>
        }
      >
        <VStack gap="md">
          <FilterBar label="Source">
            <FilterChip active={!source} onClick={() => set("source", null)} count={first ? `(${first.counts.total})` : undefined}>All</FilterChip>
            {PROBLEM_SOURCES.map((s) => (
              <FilterChip key={s} active={source === s} onClick={() => set("source", s)} count={first ? `(${first.counts.by_source[s] ?? 0})` : undefined}>
                {problemSourceLabel(s)}
              </FilterChip>
            ))}
          </FilterBar>
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-none">
              <span className="text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]">Severity</span>
              <select className={SELECT} value={severity ?? ""} onChange={(e) => set("severity", e.target.value || null)}>
                <option value="">All severities</option>
                {PROBLEM_SEVERITIES.map((s) => <option key={s} value={s} className="capitalize">{s}</option>)}
              </select>
            </label>
            <label className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-none">
              <span className="text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]">Cloud account</span>
              <select className={SELECT} value={connectionId ?? ""} onChange={(e) => set("connection_id", e.target.value || null)}>
                <option value="">All accounts</option>
                {connectionId && !accounts.data?.some((a) => a.id === connectionId) && <option value={connectionId}>{accountName(connectionId)}</option>}
                {accounts.data?.map((a) => <option key={a.id} value={a.id}>{accountName(a.id)}</option>)}
              </select>
            </label>
          </div>

          {list.isLoading ? (
            <VStack gap="sm" aria-busy="true" aria-label="Loading problems">
              {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
            </VStack>
          ) : isDeniedError(list.error) ? (
            <ErrorState variant="denied" title="You do not have access to problems" description="Your role is not permitted to read this. Ask an administrator if you need it." />
          ) : list.error && rows.length === 0 ? (
            <ErrorState
              title="We could not load problems"
              description="The request did not complete, so this is not an all-clear. Nothing in your cloud changed."
              detail={list.error.message}
              action={<Button variant="secondary" size="sm" onClick={() => void list.mutate()}>Try again</Button>}
            />
          ) : rows.length === 0 && empty ? (
            <EmptyState variant="bordered" title={empty.title} description={empty.description} />
          ) : (
            <VStack gap="sm">
              <DataTable caption="Open problems" rows={rows} columns={columns} getRowKey={(p) => `${p.source}:${p.id}`} />
              <HStack gap="sm" align="center" wrap>
                <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                  Showing {rows.length} of {first?.counts.filtered_total ?? rows.length}
                </span>
                {hasMore && (
                  <Button size="sm" variant="secondary" loading={list.isValidating} onClick={() => void list.setSize(pages.length + 1)}>Load more</Button>
                )}
              </HStack>
              {first?.truncated && (
                <p role="status" className="text-[var(--text-xs)] text-[var(--fg-muted)]">There are more problems than this list can hold, so the numbers are a minimum.</p>
              )}
              {list.error && (
                <p role="alert" className="break-words text-[var(--text-xs)] text-[var(--status-danger)]">
                  The list could not be updated, so it may be out of date or incomplete. {list.error.message}
                </p>
              )}
            </VStack>
          )}
        </VStack>
      </Section>
    </VStack>
  );
}

function SourcesPanel({ sources }: { sources: ProblemSourceState[] }) {
  const gaps = sources.some((s) => problemSourceDisplay(s).intent !== "success");
  return (
    <Card variant={gaps ? "warning" : "default"} density="compact">
      <VStack gap="sm">
        <h2 className="text-[var(--text-sm)] font-semibold text-[var(--fg)]">What was checked</h2>
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {sources.map((s) => {
            const d = problemSourceDisplay(s);
            const why = [...(s.reasons ?? []).map(problemSourceReasonText), ...(s.note ? [s.note] : [])];
            return (
              <li key={s.source} className="min-w-0 text-[var(--text-xs)]">
                <HStack gap="sm" align="center" wrap>
                  <span className="font-medium text-[var(--fg)]">{problemSourceLabel(s.source)}</span>
                  <Badge intent={d.intent} size="xs">{d.label}</Badge>
                  <span className="tabular-nums text-[var(--fg-muted)]">{s.open_count} open</span>
                </HStack>
                {why.length > 0 && <p className="mt-1 break-words text-[var(--fg-muted)]">{why.join("; ")}</p>}
              </li>
            );
          })}
        </ul>
      </VStack>
    </Card>
  );
}
