"use client";

import { useState } from "react";
import useSWR from "swr";
import {
  Button,
  DataTable,
  DateTime,
  EmptyState,
  ErrorState,
  HStack,
  PageHeader,
  Skeleton,
  VStack,
} from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { isDeniedError } from "@/lib/api/client";
import { fetchScans, isScansNotEnabled, isTerminal, type Scan, type ScanPage } from "@/lib/api/scans";
import { roleMayCallApi } from "@/lib/api-authz";
import { useCloudAccounts } from "@/lib/data";
import { useSession } from "@/lib/use-session";
import { EngineLabel, NotEnabledState, SimulatedBadge, StatusBadge, SummaryLine } from "./ScanBits";
import { StartScanPanel } from "./StartScanPanel";

/**
 * Extended scans: the history of engine scans of the tenant's connected accounts, newest first.
 *
 * Engine-neutral (contract 0b): the engine is an attribute of each scan, not the name of the page. A scan in progress
 * refreshes on its own. An API that does not offer scanning answers 404, shown as "not enabled", never as an error.
 */

const PAGE_SIZE = 50;

export function ScansScreen() {
  const { role, isLoading: sessionLoading } = useSession();
  const mayStart = roleMayCallApi(role, "/api/scans", "POST"); // ADMIN, SECOPS; the edge and the API decide again
  const [starting, setStarting] = useState(false);
  const [extra, setExtra] = useState<ScanPage[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const accounts = useCloudAccounts();

  const list = useSWR("scans", () => fetchScans({ limit: PAGE_SIZE }), {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
    refreshInterval: (d) => (d?.scans.some((s) => !isTerminal(s.status)) ? 10_000 : 0),
  });

  const rows: Scan[] = [...(list.data?.scans ?? []), ...extra.flatMap((p) => p.scans)];
  const nextCursor = extra.length > 0 ? extra[extra.length - 1].nextCursor : (list.data?.nextCursor ?? null);
  const aliasOf = (id: string) => accounts.data?.find((a) => a.id === id)?.alias;

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await fetchScans({ limit: PAGE_SIZE, cursor: nextCursor });
      setExtra((x) => [...x, page]);
    } catch (e) {
      setMoreError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingMore(false);
    }
  }

  function refresh() {
    setExtra([]);
    void list.mutate();
  }

  const columns: Column<Scan>[] = [
    {
      id: "status",
      header: "Status",
      mobile: "status",
      width: "w-[130px]",
      cell: (s) => (
        <VStack gap="xs">
          <StatusBadge scan={s} />
          {s.status === "running" && s.progress !== null && (
            <span className="text-[var(--text-xs)] text-[var(--fg-muted)] tabular-nums">{s.progress}%</span>
          )}
        </VStack>
      ),
    },
    {
      id: "account",
      header: "Account",
      mobile: "title",
      cell: (s) => (
        <VStack gap="xs" className="min-w-0">
          <span className="text-[var(--text-sm)] font-medium text-[var(--fg)] break-words">
            {aliasOf(s.cloudAccountId) ?? "Cloud account"}
          </span>
          <span className="text-[var(--text-xs)] text-[var(--fg-muted)] uppercase">{s.provider || "provider not reported"}</span>
        </VStack>
      ),
    },
    { id: "engine", header: "Engine", mobile: "supporting", cell: (s) => (
        <span className="flex flex-wrap items-center gap-2">
          <EngineLabel engine={s.engine} version={s.engineVersion} />
          <SimulatedBadge simulated={s.simulated} />
        </span>
      ),
    },
    { id: "summary", header: "Results", mobile: "supporting", cell: (s) => <SummaryLine summary={s.summary} /> },
    {
      id: "when",
      header: "Started",
      mobile: "supporting",
      cell: (s) => (
        <span className="text-[var(--text-xs)]">
          <DateTime value={s.startedAt ?? s.createdAt} variant="both" />
        </span>
      ),
    },
  ];

  const notEnabled = isScansNotEnabled(list.error);

  return (
    <VStack gap="lg">
      <PageHeader
        title="Extended scans"
        description="Pre-release. Additional read-only checks of your connected cloud accounts, with every result shown as passed, failed, or why it could not be assessed. Coverage is still being validated."
        actions={
          <>
            {list.data && (
              <Button variant="ghost" size="sm" onClick={refresh}>
                Refresh
              </Button>
            )}
            {mayStart && !notEnabled && !starting && (
              <Button size="sm" onClick={() => setStarting(true)}>
                Start extended scan
              </Button>
            )}
          </>
        }
      />

      {starting && mayStart && !notEnabled && <StartScanPanel onClose={() => setStarting(false)} />}

      {sessionLoading || list.isLoading ? (
        <VStack gap="sm" aria-busy="true" aria-label="Loading extended scans">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </VStack>
      ) : notEnabled ? (
        <NotEnabledState />
      ) : isDeniedError(list.error) ? (
        <ErrorState
          title="You do not have access to extended scans"
          description="Your account is not allowed to see this. Ask an administrator if you need it."
        />
      ) : list.error ? (
        <ErrorState
          title="We could not load extended scans"
          description="The request did not complete. Nothing in your cloud changed."
          detail={list.error.message}
          action={
            <Button variant="secondary" size="sm" onClick={refresh}>
              Try again
            </Button>
          }
        />
      ) : rows.length === 0 ? (
        <EmptyState
          variant="bordered"
          title="No extended scans yet"
          description={
            mayStart
              ? "Start an extended scan of a connected account to see its results here."
              : "An administrator or security operator can start one. Results will appear here."
          }
        />
      ) : (
        <>
          <DataTable
            caption="Extended scans"
            rows={rows}
            columns={columns}
            getRowKey={(s) => s.id}
            rowHref={(s) => `/dashboard/scans/${encodeURIComponent(s.id)}`}
          />
          {nextCursor && (
            <HStack gap="sm" align="center">
              <Button size="sm" variant="secondary" disabled={loadingMore} onClick={() => void loadMore()}>
                {loadingMore ? "Loading…" : "Load more"}
              </Button>
              <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">Showing {rows.length}; there are more.</span>
            </HStack>
          )}
          {moreError && (
            <p role="alert" className="text-[var(--text-xs)] text-[var(--fg)] break-words">
              More scans could not be loaded. {moreError}
            </p>
          )}
        </>
      )}
    </VStack>
  );
}
