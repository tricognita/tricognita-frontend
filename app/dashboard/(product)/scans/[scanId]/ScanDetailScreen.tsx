"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import {
  Badge,
  Button,
  Card,
  DataTable,
  DateTime,
  EmptyState,
  ErrorState,
  FilterBar,
  FilterChip,
  HStack,
  KPI,
  PageHeader,
  Skeleton,
  Tabs,
  VStack,
} from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { isDeniedError } from "@/lib/api/client";
import {
  SEVERITIES,
  VERDICTS,
  VERDICT_DISPLAY,
  cancelScan,
  controlHref,
  ENGINE_DISPLAY_NAME,
  describeResult,
  exportScan,
  fetchCoverage,
  fetchEngines,
  fetchResults,
  fetchScan,
  isCleanPass,
  isScansNotEnabled,
  isTerminal,
  pollScan,
  primaryId,
  reasonText,
  summaryRows,
  resultUnitsNote,
  type CoverageEntry,
  type ResultFilters,
  type ResultsPage,
  type Scan,
  type ScanResult,
  type Verdict,
} from "@/lib/api/scans";
import { download } from "@/lib/export-findings";
import { roleMayCallApi } from "@/lib/api-authz";
import { useCloudAccounts } from "@/lib/data";
import { useSession } from "@/lib/use-session";
import { EngineLabel, INPUT, LABEL, ProgressBar, SimulatedBadge, SimulatedNotice, StatusBadge, VerdictBadge } from "../ScanBits";

/**
 * One extended scan: live progress while it runs, results by verdict, coverage, and the server's export.
 *
 * Honesty rules come from lib/api/scans.ts: only PASS is passing; MUTED is a muted failure; MANUAL needs review;
 * NOT_ASSESSED and ERROR always show their reason next to the verdict. A scan the page stopped watching is "still
 * running", never a result.
 */

const PAGE_SIZE = 100;
const SEVERITY_LABEL: Record<string, string> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
  informational: "Info",
};

type Tab = "results" | "coverage";

export function ScanDetailScreen({ scanId }: { scanId: string }) {
  const { role } = useSession();
  const mayCancel = roleMayCallApi(role, `/api/scans/${scanId}/cancel`, "POST");
  const accounts = useCloudAccounts();
  const scan = useSWR(`scan:${scanId}`, () => fetchScan(scanId), { revalidateOnFocus: false, shouldRetryOnError: false });
  const [tab, setTab] = useState<Tab>("results");
  const [watchNote, setWatchNote] = useState<string | null>(null);
  const [cancelState, setCancelState] = useState<"idle" | "confirm" | "busy">("idle");
  const [cancelMsg, setCancelMsg] = useState<string | null>(null);
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const s = scan.data;
  const running = !!s && !isTerminal(s.status);
  const { mutate } = scan;

  // Live progress: poll while the scan is not terminal (the runAssessment pattern: interval, limit, 404 handling).
  useEffect(() => {
    if (!running) return;
    const ctrl = new AbortController();
    void pollScan(scanId, {
      signal: ctrl.signal,
      onUpdate: (next) => void mutate(next, { revalidate: false }),
    })
      .then((out) => {
        if (out.kind === "terminal") void mutate(out.scan, { revalidate: false });
        else if (out.kind === "still_running")
          setWatchNote("This page stopped watching, but the scan may still be running. Refresh later for its result.");
        else if (out.kind === "unknown") setWatchNote(`Progress could not be read: ${out.reason}.`);
      })
      .catch((e: unknown) => {
        if (!ctrl.signal.aborted) setWatchNote(`Progress could not be read: ${e instanceof Error ? e.message : String(e)}`);
      });
    return () => ctrl.abort();
  }, [running, scanId, mutate]);

  async function confirmCancel() {
    if (cancelState === "busy") return;
    setCancelState("busy");
    setCancelMsg(null);
    try {
      await cancelScan(scanId);
      setCancelMsg("Cancellation requested. A queued scan stops at once; a running one stops shortly, and its status will say so.");
      void mutate();
    } catch (e) {
      setCancelMsg(`The scan was not cancelled. ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setCancelState("idle");
    }
  }

  async function doExport(format: "csv" | "json") {
    if (exporting) return;
    setExporting(true);
    setExportMsg(null);
    try {
      const f = await exportScan(scanId, format);
      download(f.text, f.filename, f.type);
    } catch (e) {
      setExportMsg(`Nothing was downloaded. ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setExporting(false);
    }
  }

  const crumbs = [{ label: "Extended scans", href: "/dashboard/scans" }, { label: "Scan" }];

  if (scan.isLoading) {
    return (
      <VStack gap="lg" aria-busy="true" aria-label="Loading the scan">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-64 w-full" />
      </VStack>
    );
  }
  if (scan.error || !s) {
    return (
      <VStack gap="lg">
        <PageHeader title="Extended scan" breadcrumbs={crumbs} />
        {isScansNotEnabled(scan.error) ? (
          <EmptyState
            variant="bordered"
            title="This scan was not found"
            description="It does not exist for your organisation, or extended scanning is not enabled on this environment."
          />
        ) : isDeniedError(scan.error) ? (
          <ErrorState title="You do not have access to this scan" description="Ask an administrator if you need it." />
        ) : (
          <ErrorState
            title="We could not load this scan"
            description="The request did not complete. Nothing in your cloud changed."
            detail={scan.error?.message}
            action={
              <Button variant="secondary" size="sm" onClick={() => void mutate()}>
                Try again
              </Button>
            }
          />
        )}
      </VStack>
    );
  }

  const alias = accounts.data?.find((a) => a.id === s.cloudAccountId)?.alias ?? "Cloud account";

  return (
    <VStack gap="lg">
      <PageHeader
        title={`Extended scan of ${alias}`}
        breadcrumbs={crumbs}
        meta={
          <HStack gap="sm" align="center" className="flex-wrap">
            <StatusBadge scan={s} />
            <EngineLabel engine={s.engine} version={s.engineVersion} />
            <SimulatedBadge simulated={s.simulated} />
            <span className="text-[var(--text-xs)] uppercase text-[var(--fg-muted)]">{s.provider}</span>
            {s.attempt > 1 && <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">Attempt {s.attempt}</span>}
          </HStack>
        }
        actions={
          <>
            {s.status === "completed" && (
              <>
                <Button variant="secondary" size="sm" disabled={exporting} onClick={() => void doExport("csv")}>
                  Export CSV
                </Button>
                <Button variant="secondary" size="sm" disabled={exporting} onClick={() => void doExport("json")}>
                  Export JSON
                </Button>
              </>
            )}
            {mayCancel && running && !s.cancelRequested && cancelState === "idle" && (
              <Button variant="danger" size="sm" onClick={() => setCancelState("confirm")}>
                Cancel scan
              </Button>
            )}
          </>
        }
      />
      <SimulatedNotice simulated={s.simulated} />

      {cancelState !== "idle" && mayCancel && (
        <Card>
          <HStack gap="sm" align="center" className="flex-wrap">
            <span className="text-[var(--text-sm)] text-[var(--fg)]">Cancel this scan? Results gathered so far are not kept as a completed scan.</span>
            <Button variant="danger" size="sm" disabled={cancelState === "busy"} onClick={() => void confirmCancel()}>
              {cancelState === "busy" ? "Cancelling…" : "Confirm cancel"}
            </Button>
            <Button variant="ghost" size="sm" disabled={cancelState === "busy"} onClick={() => setCancelState("idle")}>
              Keep running
            </Button>
          </HStack>
        </Card>
      )}
      {cancelMsg && (
        <p role="status" className="text-[var(--text-sm)] text-[var(--fg)]">
          {cancelMsg}
        </p>
      )}
      {exportMsg && (
        <p role="alert" className="text-[var(--text-sm)] text-[var(--fg)] break-words">
          {exportMsg}
        </p>
      )}

      <ScanTimes scan={s} />
      <ScanProgress scan={s} note={watchNote} />
      <ScanSummaryCards scan={s} />

      {s.status === "completed" || s.summary ? (
        <VStack gap="md">
          <Tabs
            ariaLabel="Scan detail"
            activeId={tab}
            onSelect={(id) => setTab(id as Tab)}
            items={[
              { id: "results", label: "Results" },
              { id: "coverage", label: "Coverage" },
            ]}
          />
          {tab === "results" ? (
            <ResultsPanel scanId={scanId} scanRevision={`${s.status}:${s.attempt}:${s.finishedAt ?? ""}:${s.progress ?? ""}`} />
          ) : (
            <CoveragePanel scanId={scanId} scanRevision={`${s.status}:${s.attempt}:${s.finishedAt ?? ""}:${s.progress ?? ""}`} />
          )}
        </VStack>
      ) : null}
    </VStack>
  );
}

function ScanTimes({ scan }: { scan: Scan }) {
  return (
    <HStack gap="md" className="flex-wrap text-[var(--text-xs)] text-[var(--fg-muted)]">
      <span>
        Requested <DateTime value={scan.createdAt} variant="both" />
        {scan.requestedBy ? ` by ${scan.requestedBy}` : ""}
      </span>
      {scan.startedAt && (
        <span>
          Started <DateTime value={scan.startedAt} variant="both" />
        </span>
      )}
      {scan.finishedAt && (
        <span>
          Finished <DateTime value={scan.finishedAt} variant="both" />
        </span>
      )}
    </HStack>
  );
}

function ScanProgress({ scan, note }: { scan: Scan; note: string | null }) {
  let body: React.ReactNode = null;
  if (scan.status === "queued") body = <p className="text-[var(--text-sm)] text-[var(--fg)]">Queued. Waiting for a scan worker to pick it up.</p>;
  else if (scan.cancelRequested && !isTerminal(scan.status))
    body = <p className="text-[var(--text-sm)] text-[var(--fg)]">Cancellation requested. The scan is stopping.</p>;
  else if (scan.status === "running")
    body =
      scan.progress !== null ? (
        <ProgressBar value={scan.progress} label="Scan progress" />
      ) : (
        <p className="text-[var(--text-sm)] text-[var(--fg)]">Running. The engine does not report progress; this page updates when it finishes.</p>
      );
  else if (scan.status === "failed" || scan.status === "dead")
    body = (
      <p role="alert" className="text-[var(--text-sm)] text-[var(--fg)] break-words">
        {scan.status === "dead" ? "The scan failed after every retry." : "The scan failed."}{" "}
        {scan.error ? `Reason: ${scan.error}` : "No reason was given."} Checks without a result are listed as error or not
        assessed, never as passed.
      </p>
    );
  else if (scan.status === "cancelled") body = <p className="text-[var(--text-sm)] text-[var(--fg)]">This scan was cancelled.</p>;
  else if (scan.status === "unknown")
    body = <p className="text-[var(--text-sm)] text-[var(--fg)]">The API reported a status this page does not recognise.</p>;
  if (!body && !note) return null;
  return (
    <VStack gap="xs" aria-live="polite">
      {body}
      {note && <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">{note}</p>}
    </VStack>
  );
}

function ScanSummaryCards({ scan }: { scan: Scan }) {
  // Same SWR key as the Coverage tab, so this is one shared request; the note degrades to the results-only wording.
  const cov = useSWR(`scan-coverage:${scan.id}`, () => fetchCoverage(scan.id), { revalidateOnFocus: false, shouldRetryOnError: false });
  if (!scan.summary) return null;
  const rows = summaryRows(scan.summary);
  const clean = isCleanPass(scan.summary);
  return (
    <VStack gap="sm">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        {rows.map((r) => (
          <KPI key={r.verdict} label={r.label} value={r.count} intent={r.count > 0 ? r.intent : "neutral"} />
        ))}
      </div>
      <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">{resultUnitsNote(scan.summary, cov.data ?? null)}</p>
      <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
        {clean
          ? "Every expected check ran and passed."
          : "Pass counts only checks that ran and passed. Muted failures, errors, checks not assessed and checks needing review are not passes."}
      </p>
    </VStack>
  );
}

// ── Results ─────────────────────────────────────────────────────────────────

function ResultsPanel({ scanId, scanRevision }: { scanId: string; scanRevision: string }) {
  const [filters, setFilters] = useState<ResultFilters>({});
  const [draft, setDraft] = useState({ service: "", framework: "", q: "" });
  const [extra, setExtra] = useState<{ key: string; pages: ResultsPage[] }>({ key: "", pages: [] });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const engines = useSWR("scan-engines", fetchEngines, { revalidateOnFocus: false, shouldRetryOnError: false });
  const key = `scan-results:${scanId}:${scanRevision}:${JSON.stringify(filters)}`;
  const page = useSWR(key, () => fetchResults(scanId, filters, null, PAGE_SIZE), {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  const more = extra.key === key ? extra.pages : [];
  const rows = [...(page.data?.results ?? []), ...more.flatMap((p) => p.results)];
  const nextCursor = more.length > 0 ? more[more.length - 1].nextCursor : (page.data?.nextCursor ?? null);
  const isFiltered = Object.values(filters).some(Boolean);

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const p = await fetchResults(scanId, filters, nextCursor, PAGE_SIZE);
      setExtra({ key, pages: [...more, p] });
    } catch (e) {
      setMoreError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingMore(false);
    }
  }

  const columns: Column<ScanResult>[] = [
    {
      id: "verdict",
      header: "Verdict",
      mobile: "status",
      width: "w-[220px]",
      cell: (r) => {
        const d = describeResult(r);
        return (
          <VStack gap="xs">
            <VerdictBadge verdict={r.verdict} mutedStatus={r.mutedStatus} />
            {d.reasonProminent && d.reasonText && (
              <span className="text-[var(--text-xs)] text-[var(--fg)] break-words">{d.reasonText}</span>
            )}
          </VStack>
        );
      },
    },
    {
      id: "rule",
      header: "Rule",
      mobile: "title",
      cell: (r) => {
        const id = primaryId(r);
        const href = controlHref(r.tricognitaControl);
        return (
          <VStack gap="xs" className="min-w-0">
            <span className="text-[var(--text-sm)] font-medium text-[var(--fg)] break-words">{r.title || r.engineCheckId}</span>
            <HStack gap="xs" align="center" className="flex-wrap">
              {id.unmapped ? (
                <Badge intent="neutral" size="xs">
                  Unmapped rule
                </Badge>
              ) : (
                <span className="font-mono text-[var(--text-xs)] text-[var(--fg)]">{id.text}</span>
              )}
              {href && r.tricognitaControl !== id.text && (
                <Link href={href} className="font-mono text-[var(--text-xs)] text-[var(--brand-primary)] underline">
                  {r.tricognitaControl}
                </Link>
              )}
              {href && r.tricognitaControl === id.text && (
                <Link href={href} className="text-[var(--text-xs)] text-[var(--brand-primary)] underline">
                  Open control
                </Link>
              )}
            </HStack>
            <span className="font-mono text-[10px] text-[var(--fg-subtle)] break-all">
              {"engine check "}
              {r.engineCheckId}
            </span>
          </VStack>
        );
      },
    },
    {
      id: "resource",
      header: "Resource",
      mobile: "supporting",
      cell: (r) => (
        <VStack gap="xs" className="min-w-0">
          <span className="text-[var(--text-xs)] text-[var(--fg)] break-all">{r.resource.name || r.resource.uid || "Not reported"}</span>
          {r.resource.type && <span className="text-[10px] text-[var(--fg-subtle)]">{r.resource.type}</span>}
          <span className="text-[10px] text-[var(--fg-subtle)]">{r.resource.region || "No region"}</span>
        </VStack>
      ),
    },
    {
      id: "severity",
      header: "Severity",
      mobile: "supporting",
      width: "w-[90px]",
      cell: (r) => <span className="text-[var(--text-xs)]">{SEVERITY_LABEL[r.severity] ?? (r.severity || "Not rated")}</span>,
    },
    {
      id: "service",
      header: "Service",
      mobile: "supporting",
      width: "w-[110px]",
      cell: (r) => <span className="font-mono text-[var(--text-xs)]">{r.service}</span>,
    },
    {
      id: "remediation",
      header: "Remediation",
      mobile: "supporting",
      cell: (r) =>
        r.verdict === "PASS" ? null : (
          <VStack gap="xs" className="min-w-0">
            {r.remediationText && (
              <span className="text-[var(--text-xs)] text-[var(--fg-muted)] line-clamp-3">{r.remediationText}</span>
            )}
            {r.remediationUrl && (
              <a
                href={r.remediationUrl}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="text-[var(--text-xs)] text-[var(--brand-primary)] underline"
              >
                Remediation guidance
              </a>
            )}
          </VStack>
        ),
    },
    {
      id: "engine",
      header: "Engine",
      mobile: "hidden",
      cell: (r) => (
        <span className="flex flex-wrap items-center gap-2">
          <EngineLabel engine={r.engine} version={r.engineVersion} />
          <SimulatedBadge simulated={r.simulated} />
        </span>
      ),
    },
  ];

  const set = (patch: Partial<ResultFilters>) => setFilters((f) => ({ ...f, ...patch }));
  const apply = () => set({ service: draft.service.trim(), framework: draft.framework.trim(), q: draft.q.trim() });
  const engineNames = (engines.data ?? []).map((e) => e.engine);

  return (
    <VStack gap="md">
      <FilterBar label="Filter by verdict">
        <FilterChip active={!filters.verdict} onClick={() => set({ verdict: "" })}>
          Any verdict
        </FilterChip>
        {VERDICTS.map((v: Verdict) => (
          <FilterChip key={v} active={filters.verdict === v} onClick={() => set({ verdict: v })}>
            {VERDICT_DISPLAY[v].label}
          </FilterChip>
        ))}
      </FilterBar>
      <FilterBar label="Filter by severity">
        <FilterChip active={!filters.severity} onClick={() => set({ severity: "" })}>
          Any severity
        </FilterChip>
        {SEVERITIES.map((sv) => (
          <FilterChip key={sv} active={filters.severity === sv} onClick={() => set({ severity: sv })}>
            {SEVERITY_LABEL[sv]}
          </FilterChip>
        ))}
      </FilterBar>
      {engineNames.length > 0 && (
        <FilterBar label="Filter by engine">
          <FilterChip active={!filters.engine} onClick={() => set({ engine: "" })}>
            Any engine
          </FilterChip>
          {engineNames.map((e, i) => (
            <FilterChip key={e} active={filters.engine === e} onClick={() => set({ engine: e })}>
              {engineNames.length > 1 ? `${ENGINE_DISPLAY_NAME} ${i + 1}` : ENGINE_DISPLAY_NAME}
            </FilterChip>
          ))}
        </FilterBar>
      )}
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          apply();
        }}
      >
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Service</span>
          <input className={INPUT} value={draft.service} maxLength={64} placeholder="e.g. storage" onChange={(e) => setDraft({ ...draft, service: e.target.value })} />
        </label>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Framework</span>
          <input className={INPUT} value={draft.framework} maxLength={128} placeholder="e.g. CIS-3.0" onChange={(e) => setDraft({ ...draft, framework: e.target.value })} />
        </label>
        <label className="flex flex-col gap-1 grow">
          <span className={LABEL}>Search</span>
          <input
            type="search"
            className={INPUT}
            value={draft.q}
            maxLength={200}
            placeholder="Rule, check, resource or title"
            onChange={(e) => setDraft({ ...draft, q: e.target.value })}
          />
        </label>
        <Button size="sm" variant="secondary" onClick={apply}>
          Apply
        </Button>
        {/* Enter in any field applies the filters. */}
        <input type="submit" hidden />
        {isFiltered && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setFilters({});
              setDraft({ service: "", framework: "", q: "" });
            }}
          >
            Clear filters
          </Button>
        )}
      </form>

      {page.isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : page.error ? (
        isScansNotEnabled(page.error) ? (
          <EmptyState variant="bordered" title="Results are not available" description="The API does not serve results for this scan." />
        ) : (
          <ErrorState
            title="We could not load the results"
            description="The request did not complete. This is not an empty result."
            detail={page.error.message}
            action={
              <Button variant="secondary" size="sm" onClick={() => void page.mutate()}>
                Try again
              </Button>
            }
          />
        )
      ) : rows.length === 0 ? (
        <EmptyState
          variant="bordered"
          title={isFiltered ? "No results match these filters" : "No results recorded"}
          description={
            isFiltered
              ? "Clear the filters to see every result."
              : "The scan recorded no results. Check the coverage tab: no results is not the same as passing."
          }
        />
      ) : (
        <>
          <DataTable caption="Scan results" rows={rows} columns={columns} getRowKey={(r) => `${r.engine}:${r.engineCheckId}:${r.resource.uid}:${r.resource.region}`} density="compact" />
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
              More results could not be loaded. {moreError}
            </p>
          )}
        </>
      )}
    </VStack>
  );
}

// ── Coverage ────────────────────────────────────────────────────────────────

const COVERAGE_ORDER: Record<string, number> = { ERROR: 0, NOT_ASSESSED: 1, UNKNOWN: 2, FAIL: 3, MUTED: 4, MANUAL: 5, PASS: 6 };

function CoveragePanel({ scanId, scanRevision }: { scanId: string; scanRevision: string }) {
  const cov = useSWR(`scan-coverage:${scanId}:${scanRevision}`, () => fetchCoverage(scanId), { revalidateOnFocus: false, shouldRetryOnError: false });
  if (cov.isLoading) return <Skeleton className="h-40 w-full" />;
  if (cov.error) {
    return isScansNotEnabled(cov.error) ? (
      <EmptyState variant="bordered" title="Coverage is not available" description="The API does not serve coverage for this scan." />
    ) : (
      <ErrorState
        title="We could not load coverage"
        description="The request did not complete."
        detail={cov.error.message}
        action={
          <Button variant="secondary" size="sm" onClick={() => void cov.mutate()}>
            Try again
          </Button>
        }
      />
    );
  }
  const c = cov.data!;
  const rows = [...c.checks].sort((a, b) => (COVERAGE_ORDER[a.verdict] ?? 9) - (COVERAGE_ORDER[b.verdict] ?? 9));
  const notRun = rows.filter((r) => r.verdict === "NOT_ASSESSED" || r.verdict === "ERROR").length;
  const columns: Column<CoverageEntry>[] = [
    {
      id: "verdict",
      header: "Verdict",
      mobile: "status",
      width: "w-[140px]",
      cell: (r) => <VerdictBadge verdict={r.verdict} />,
    },
    { id: "check", header: "Engine check", mobile: "title", cell: (r) => <span className="font-mono text-[var(--text-xs)] break-all">{r.checkId}</span> },
    {
      id: "why",
      header: "Why",
      mobile: "supporting",
      cell: (r) => <span className="text-[var(--text-xs)] text-[var(--fg)]">{r.verdict === "PASS" || r.verdict === "FAIL" ? "" : reasonText(r.reason, r.verdict)}</span>,
    },
  ];
  return (
    <VStack gap="md">
      <p className="text-[var(--text-sm)] text-[var(--fg)]">
        {c.expected} checks were expected for this account. Coverage counts checks; the Results tab counts results (one per check per resource).{" "}
        {notRun > 0
          ? `${notRun} of them have no result (not assessed or error); each says why below.`
          : "Every expected check produced a result."}
      </p>
      {Object.keys(c.counts).length > 0 && (
        <HStack gap="sm" className="flex-wrap">
          {Object.entries(c.counts).map(([k, n]) => (
            <span key={k} className="text-[var(--text-xs)] text-[var(--fg-muted)] tabular-nums">
              {(VERDICT_DISPLAY[k.toUpperCase() as Verdict]?.label ?? k.replace(/_/g, " "))}: {n}
            </span>
          ))}
        </HStack>
      )}
      {rows.length === 0 ? (
        <EmptyState variant="bordered" title="No coverage recorded" description="The API returned no expected checks for this scan." />
      ) : (
        <DataTable caption="Expected checks" rows={rows} columns={columns} getRowKey={(r) => r.checkId} density="compact" />
      )}
    </VStack>
  );
}
