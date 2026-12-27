"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import useSWRInfinite from "swr/infinite";
import { Badge, Button, Card, DataTable, DateTime, EmptyState, ErrorState, FilterBar, FilterChip, HStack, Section, Skeleton, VStack } from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { isDeniedError } from "@/lib/api/client";
import {
  THREAT_SEARCH_MAX,
  THREAT_SEVERITIES,
  THREAT_SOURCES,
  THREAT_STATUSES,
  detectionsPath,
  emptyDetectionsText,
  fetchDetectionsPage,
  groupSourceStates,
  normalizeSeverity,
  sourceLabel,
  type ThreatDetection,
  type ThreatDetectionsPage,
  type ThreatSeverity,
  type ThreatSource,
  type ThreatSourceState,
  type ThreatStatus,
} from "@/lib/api/threats";
import { useCloudAccounts } from "@/lib/data";
import { SeverityText } from "../findings/FindingState";

const INPUT =
  "min-w-0 rounded-[var(--radius-tight)] border border-[var(--border)] bg-transparent px-2.5 py-1.5 text-[var(--text-xs)] text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]";

/** Threat detections list with source coverage, filters, and cursor pagination. */
export function DetectionsSection() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const accounts = useCloudAccounts();

  const rawStatus = params.get("status")?.toLowerCase() ?? "";
  const status = (THREAT_STATUSES as readonly string[]).includes(rawStatus) ? (rawStatus as ThreatStatus) : null;
  const rawSev = params.get("severity")?.toLowerCase() ?? "";
  const severity = (THREAT_SEVERITIES as readonly string[]).includes(rawSev) ? (rawSev as ThreatSeverity) : null;
  const rawSource = params.get("source")?.toLowerCase() ?? "";
  const source = (THREAT_SOURCES as readonly string[]).includes(rawSource) ? (rawSource as ThreatSource) : null;
  const q = (params.get("q") ?? "").trim();
  const filtered = Boolean(status || severity || source || q);

  const latest = React.useRef(params.toString());
  React.useEffect(() => {
    latest.current = params.toString();
  }, [params]);

  const set = (key: "status" | "severity" | "source" | "q", value: string | null) => {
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

  const list = useSWRInfinite<ThreatDetectionsPage, Error>(
    (_index, prev: ThreatDetectionsPage | null) =>
      prev && !prev.next_cursor ? null : detectionsPath({ status, severity, source, q }, prev?.next_cursor ?? null),
    fetchDetectionsPage,
    { revalidateOnFocus: false, revalidateFirstPage: false, shouldRetryOnError: false },
  );

  const pages = list.data ?? [];
  const first = pages[0];
  const rows = pages.flatMap((p) => p.detections);
  const hasMore = Boolean(pages[pages.length - 1]?.next_cursor);
  const counts = first?.counts ?? { open: 0, closed: 0 };
  const sourceStates = first?.source_states ?? [];
  const assessmentState = first?.assessment_state ?? "not_assessed";

  const accountName = (id: string) => {
    const match = accounts.data?.find((a) => a.id === id);
    return match ? match.alias || match.accountIdMasked : `Account ${id.slice(0, 8)}`;
  };

  const columns: Column<ThreatDetection>[] = [
    {
      id: "title",
      header: "Title",
      mobile: "title",
      cell: (d) => (
        <VStack gap="xs" className="min-w-0">
          <span className="break-words text-[var(--text-sm)] font-medium text-[var(--fg)]">{d.title || d.rule_id}</span>
          <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">{sourceLabel(d.source)}</span>
        </VStack>
      ),
    },
    {
      id: "severity",
      header: "Severity",
      mobile: "status",
      cell: (d) => {
        const sev = normalizeSeverity(d.severity);
        return sev === "unknown" ? <Badge intent="neutral" size="xs">Unknown</Badge> : <SeverityText severity={sev} />;
      },
    },
    {
      id: "who",
      header: "Who",
      mobile: "supporting",
      cell: (d) => <span className="break-words">{d.principal || "Not recorded"}</span>,
    },
    {
      id: "region",
      header: "Region",
      mobile: "supporting",
      cell: (d) => d.region || "Not recorded",
    },
    {
      id: "last_seen",
      header: "Last seen",
      mobile: "supporting",
      cell: (d) => <DateTime value={d.last_seen_at} variant="relative" />,
    },
    {
      id: "events",
      header: "Events",
      align: "right",
      mobile: "supporting",
      cell: (d) => <span className="tabular-nums">{d.event_count}</span>,
    },
    {
      id: "status",
      header: "Status",
      mobile: "supporting",
      cell: (d) => (
        <Badge size="xs" intent={d.status === "open" ? "danger" : d.status === "closed" ? "neutral" : "warning"}>
          {d.status === "open" ? "Open" : d.status === "closed" ? "Closed" : "Unknown"}
        </Badge>
      ),
    },
  ];

  const empty = emptyDetectionsText(assessmentState, sourceStates, filtered);

  return (
    <Section
      title="Detections"
      description="Changes and sign-ins are checked at every scan, not reads and not in real time."
      actions={
        <HStack gap="sm" align="center" wrap>
          {filtered && <Button variant="ghost" size="sm" onClick={clear}>Clear filters</Button>}
          {first && <Button variant="ghost" size="sm" onClick={() => void list.mutate()}>Refresh</Button>}
        </HStack>
      }
    >
      <VStack gap="md">
        {first && <SourceCoveragePanel states={sourceStates} accountName={accountName} />}

        <VStack gap="sm">
          <FilterBar label="Status">
            <FilterChip active={!status} onClick={() => set("status", null)} count={first ? `(${counts.open + counts.closed})` : undefined}>
              All
            </FilterChip>
            <FilterChip active={status === "open"} intent="danger" onClick={() => set("status", "open")} count={first ? `(${counts.open})` : undefined}>
              Open
            </FilterChip>
            <FilterChip active={status === "closed"} onClick={() => set("status", "closed")} count={first ? `(${counts.closed})` : undefined}>
              Closed
            </FilterChip>
          </FilterBar>

          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              set("q", String(new FormData(e.currentTarget).get("q") ?? "").trim() || null);
            }}
          >
            <label className="flex min-w-0 flex-[1_1_8rem] flex-col gap-1 sm:flex-none">
              <span className="text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]">Severity</span>
              <select
                aria-label="Filter by severity"
                className={`${INPUT} w-full sm:w-40`}
                value={severity ?? ""}
                onChange={(e) => set("severity", e.target.value || null)}
              >
                <option value="">All severities</option>
                {THREAT_SEVERITIES.map((s) => (
                  <option key={s} value={s} className="capitalize">{s}</option>
                ))}
              </select>
            </label>

            <label className="flex min-w-0 flex-[1_1_8rem] flex-col gap-1 sm:flex-none">
              <span className="text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]">Source</span>
              <select
                aria-label="Filter by source"
                className={`${INPUT} w-full sm:w-40`}
                value={source ?? ""}
                onChange={(e) => set("source", e.target.value || null)}
              >
                <option value="">All sources</option>
                {THREAT_SOURCES.map((s) => (
                  <option key={s} value={s}>{sourceLabel(s)}</option>
                ))}
              </select>
            </label>

            <label className="flex min-w-0 flex-[2_1_12rem] flex-col gap-1 sm:max-w-xs">
              <span className="text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]">Search</span>
              <input
                key={q}
                name="q"
                type="search"
                defaultValue={q}
                maxLength={THREAT_SEARCH_MAX}
                placeholder="Title or rule id"
                className={`${INPUT} w-full`}
              />
            </label>

            <Button type="submit" size="sm" variant="secondary">Search</Button>
          </form>
        </VStack>

        {list.isLoading ? (
          <VStack gap="sm" aria-busy="true" aria-label="Loading detections">
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </VStack>
        ) : isDeniedError(list.error) ? (
          <ErrorState
            variant="denied"
            title="You do not have access to threat detections"
            description="Your role is not permitted to read this. Ask an administrator if you need it."
          />
        ) : list.error && rows.length === 0 ? (
          <ErrorState
            title="We could not load threat detections"
            description="The request did not complete, so this is not an all-clear. Nothing in your cloud changed."
            detail={list.error.message}
            action={<Button variant="secondary" size="sm" onClick={() => void list.mutate()}>Try again</Button>}
          />
        ) : rows.length === 0 && !hasMore ? (
          <EmptyState variant="bordered" title={empty.title} description={empty.description} />
        ) : (
          <VStack gap="sm">
            <DataTable
              caption="Threat detections"
              rows={rows}
              columns={columns}
              getRowKey={(d) => d.id}
              rowHref={(d) => `/dashboard/threats/${encodeURIComponent(d.id)}`}
            />
            <HStack gap="sm" align="center" wrap>
              <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                Showing {rows.length} {rows.length === 1 ? "detection" : "detections"}
              </span>
              {hasMore && (
                <Button size="sm" variant="secondary" loading={list.isValidating} onClick={() => void list.setSize(pages.length + 1)}>
                  Load more
                </Button>
              )}
            </HStack>
            {list.error && (
              <p role="alert" className="break-words text-[var(--text-xs)] text-[var(--status-danger)]">
                The list could not be updated, so it may be out of date or incomplete. {list.error.message}
              </p>
            )}
          </VStack>
        )}
      </VStack>
    </Section>
  );
}

/** Shows what each connection read and did not read, grouped by source and state. */
export function SourceCoveragePanel({
  states,
  accountName,
}: {
  states: ThreatSourceState[];
  accountName: (id: string) => string;
}) {
  if (states.length === 0) {
    return (
      <Card variant="warning" density="compact">
        <VStack gap="xs">
          <p className="text-[var(--text-sm)] font-medium text-[var(--fg)]">No scan has read CloudTrail yet</p>
          <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
            Changes and sign-ins are checked at every scan, not reads and not in real time.
          </p>
        </VStack>
      </Card>
    );
  }

  const grouped = groupSourceStates(states);
  const anyUnread = states.some((s) => s.state !== "assessed");

  return (
    <Card variant={anyUnread ? "warning" : "default"} density="compact">
      <VStack gap="sm">
        <VStack gap="xs">
          <h3 className="text-[var(--text-sm)] font-semibold text-[var(--fg)]">What was checked</h3>
          <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
            Changes and sign-ins are checked at every scan, not reads and not in real time.
          </p>
        </VStack>
        <div className="grid gap-3 md:grid-cols-2">
          {grouped.map((conn) => (
            <div key={conn.connectionId} className="min-w-0 rounded-[var(--radius-tight)] border border-[var(--border-subtle)] bg-[var(--surface-raised)] p-3">
              <p className="break-words text-[var(--text-sm)] font-medium text-[var(--fg)]">{accountName(conn.connectionId)}</p>
              <VStack gap="sm" className="mt-2">
                {conn.sources.map((src) => (
                  <div key={src.source} className="min-w-0">
                    <p className="text-[var(--text-xs)] font-semibold text-[var(--fg)]">{src.label}</p>
                    <VStack gap="xs" className="mt-1">
                      {src.read.length > 0 && (
                        <div className="min-w-0">
                          <Badge intent="success" size="xs">Read</Badge>
                          <ul className="mt-1 space-y-0.5 text-[var(--text-xs)] text-[var(--fg-muted)]">
                            {src.read.map((r) => (
                              <li key={`${src.source}-read-${r.region}`} className="break-words">
                                <span className="font-mono text-[var(--fg)]">{r.region || "global"}</span>
                                {r.last_event_at ? (
                                  <> · read up to <DateTime value={r.last_event_at} variant="absolute" /></>
                                ) : (
                                  <> · checked <DateTime value={r.last_collected_at} variant="absolute" /> (no events yet)</>
                                )}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {src.notRead.map((group) => (
                        <div key={`${src.source}-unread-${group.reason}`} className="min-w-0">
                          <Badge intent="warning" size="xs">Not read: {group.reason}</Badge>
                          <ul className="mt-1 space-y-0.5 text-[var(--text-xs)] text-[var(--fg-muted)]">
                            {group.regions.map((r) => (
                              <li key={`${src.source}-u-${r.region}`} className="break-words">
                                <span className="font-mono text-[var(--fg)]">{r.region || "global"}</span>
                                <> · last checked <DateTime value={r.last_collected_at} variant="absolute" /></>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </VStack>
                  </div>
                ))}
              </VStack>
            </div>
          ))}
        </div>
      </VStack>
    </Card>
  );
}
