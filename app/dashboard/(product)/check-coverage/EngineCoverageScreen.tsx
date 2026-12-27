"use client";

import * as React from "react";
import useSWR from "swr";
import {
  AuthorizingState,
  Badge,
  Button,
  Card,
  DateTime,
  EmptyState,
  HStack,
  NotAuthorizedState,
  PageHeader,
  Section,
  Skeleton,
  VStack,
} from "@/lib/ui";
import { isAbortError } from "@/lib/api/client";
import {
  coverageCountsSummary,
  engineCoveragePath,
  engineCoverageStateDisplay,
  engineSourceLabel,
  fetchEngineCoverage,
  sortedCoverageReasons,
  type ConnectionCoverage,
  type EngineCoverageResponse,
  type EngineSourceCoverage,
} from "@/lib/api/engine-coverage";
import { useCloudAccounts, type Query } from "@/lib/data";
import { NotImplementedError } from "@/lib/data/types";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";
import { QueryBoundary } from "../admin/QueryBoundary";

const DESCRIPTION = "Which check engines and result sources have run, when they last succeeded, and what is missing or out of date.";
const SELECT_CLS =
  "min-w-0 rounded-[var(--radius-tight)] border border-[var(--border-default)] bg-[var(--surface-base)] px-2.5 py-1.5 text-[var(--text-xs)] text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]";
const LABEL_CLS = "text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]";

export function EngineCoverageScreen() {
  const { role, isLoading: sessionLoading } = useSession();
  const allowed = canDo(role, "viewFindings");
  const accounts = useCloudAccounts();
  const [selectedConn, setSelectedConn] = React.useState("");
  const selectId = React.useId();

  const swr = useSWR<EngineCoverageResponse, Error>(
    !sessionLoading && allowed ? engineCoveragePath(selectedConn) : null,
    fetchEngineCoverage,
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  const query: Query<EngineCoverageResponse> = {
    data: swr.data,
    error: swr.error && !isAbortError(swr.error) && !(swr.error instanceof NotImplementedError) ? swr.error : undefined,
    isLoading: swr.isLoading,
    unavailable: swr.error instanceof NotImplementedError,
    refresh: () => {
      void swr.mutate().catch(() => undefined);
    },
  };

  if (sessionLoading) return <AuthorizingState />;
  if (!allowed) {
    return (
      <VStack gap="lg">
        <PageHeader title="Check coverage" description={DESCRIPTION} />
        <NotAuthorizedState subject="check coverage" askWho="an administrator" />
      </VStack>
    );
  }

  return (
    <VStack gap="lg">
      <PageHeader
        title="Check coverage"
        description={DESCRIPTION}
        actions={
          <Button variant="ghost" size="sm" onClick={query.refresh} disabled={swr.isValidating}>
            Refresh
          </Button>
        }
      />

      <div className="flex flex-wrap items-end gap-3">
        <label htmlFor={selectId} className="flex min-w-0 flex-1 flex-col gap-1 sm:max-w-xs">
          <span className={LABEL_CLS}>Connection</span>
          <select
            id={selectId}
            className={`${SELECT_CLS} w-full`}
            value={selectedConn}
            onChange={(e) => setSelectedConn(e.target.value)}
          >
            <option value="">All connections</option>
            {(accounts.data ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.alias || a.accountIdMasked}
              </option>
            ))}
          </select>
        </label>
      </div>

      <QueryBoundary
        query={query}
        unavailableMessage="Check coverage is not available from this server yet."
        skeleton={
          <VStack gap="sm" aria-busy="true" aria-label="Loading check coverage">
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-28 w-full" />
            <Skeleton className="h-20 w-full" />
          </VStack>
        }
      >
        {(data) => (
          <VStack gap="lg">
            <Section
              title="By connection"
              description="Each engine and imported source for every connected cloud account."
            >
              {data.connections.length === 0 ? (
                <EmptyState
                  variant="bordered"
                  title={selectedConn ? "No matching connection found" : "No connected accounts"}
                  description={
                    selectedConn
                      ? "Choose another connection or show all connections."
                      : "Connect a cloud account to see which engines have checked it."
                  }
                />
              ) : (
                <VStack gap="md">
                  {data.connections.map((conn) => (
                    <ConnectionCard key={conn.connection_id} connection={conn} />
                  ))}
                  {data.truncated && (
                    <p role="status" className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                      Only the first 200 connections are shown.
                    </p>
                  )}
                </VStack>
              )}
            </Section>

            <Section
              title="Across the whole organisation"
              description="Sources recorded for the organisation as a whole, not per cloud connection."
            >
              {data.organisation_sources.length === 0 ? (
                <EmptyState
                  variant="bordered"
                  title="No organisation-wide sources recorded"
                  description="No code scans or Kubernetes manifest findings have been reported yet."
                />
              ) : (
                <Card>
                  <SourceList sources={data.organisation_sources} />
                </Card>
              )}
            </Section>
          </VStack>
        )}
      </QueryBoundary>
    </VStack>
  );
}

function ConnectionCard({ connection }: { connection: ConnectionCoverage }) {
  return (
    <Card>
      <VStack gap="md">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
          <div className="min-w-0">
            <h3 className="break-words text-[var(--text-sm)] font-semibold text-[var(--fg)]">
              {connection.label || connection.ref || "Cloud connection"}
            </h3>
            <p className="break-words text-[var(--text-xs)] text-[var(--fg-muted)]">
              {[connection.provider.toUpperCase(), connection.ref].filter(Boolean).join(" · ") || "Connection"}
            </p>
          </div>
          {!connection.enabled && (
            <Badge intent="warning" size="xs">
              Disabled
            </Badge>
          )}
        </div>
        {connection.sources.length === 0 ? (
          <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">No engines reported for this connection.</p>
        ) : (
          <SourceList sources={connection.sources} />
        )}
      </VStack>
    </Card>
  );
}

function SourceList({ sources }: { sources: EngineSourceCoverage[] }) {
  return (
    <ul className="divide-y divide-[var(--border-subtle)]">
      {sources.map((src) => (
        <SourceRow key={`${src.scope}:${src.source}`} source={src} />
      ))}
    </ul>
  );
}

function SourceRow({ source }: { source: EngineSourceCoverage }) {
  const display = engineCoverageStateDisplay(source);
  const summary = coverageCountsSummary(source);
  const reasons = sortedCoverageReasons(source.not_assessed_reasons);

  return (
    <li className="py-3 first:pt-0 last:pb-0">
      <VStack gap="xs">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <p className="min-w-0 break-words text-[var(--text-sm)] font-medium text-[var(--fg)]">
            {engineSourceLabel(source.source)}
          </p>
          <Badge intent={display.intent} size="xs">
            {display.label}
          </Badge>
        </div>

        <HStack gap="md" wrap className="text-[var(--text-xs)] text-[var(--fg-muted)]">
          <span>
            Last run:{" "}
            {source.last_good_run ? (
              <DateTime value={source.last_good_run} variant="both" className="text-[var(--fg)]" />
            ) : (
              <span className="text-[var(--fg)]">Never completed</span>
            )}
          </span>
          {source.latest_attempt_at && source.latest_attempt_at !== source.last_good_run && (
            <span>
              Latest attempt:{" "}
              <DateTime value={source.latest_attempt_at} variant="both" className="text-[var(--fg)]" />
              {source.latest_attempt_state ? ` (${source.latest_attempt_state.replaceAll("_", " ")})` : ""}
            </span>
          )}
        </HStack>

        {summary && <p className="break-words text-[var(--text-xs)] text-[var(--fg-muted)]">{summary}</p>}
        {source.note && <p className="break-words text-[var(--text-xs)] text-[var(--fg-muted)]">{source.note}</p>}

        {reasons.length > 0 && (
          <details className="mt-1">
            <summary className="cursor-pointer rounded-sm text-[var(--text-xs)] text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]">
              Why some checks were not done ({reasons.length})
            </summary>
            <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[var(--text-xs)] text-[var(--fg-muted)]">
              {reasons.map((r) => (
                <li key={r.key} className="break-words">
                  {r.label}: <span className="tabular-nums text-[var(--fg)]">{r.count}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </VStack>
    </li>
  );
}
