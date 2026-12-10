"use client";

import { Button, EmptyState, ErrorState, PageHeader, Skeleton, UnavailableState, VStack } from "@/lib/ui";
import { FindingFilters, FindingsTable, ResourceNamesNotice } from "@/lib/product";
import { filterFindings, isFindingOpen, sortFindingsByAttention } from "@/lib/domain";
import { useControls, useFindings, useResources } from "@/lib/data";
import { download, findingRows, toCsv, toJson } from "@/lib/export-findings";
import { useFindingFilters } from "./useFindingFilters";

/**
 * Findings — every resource currently failing a control, and what to do about it.
 *
 * Ordered the way the work is actually done: open items first, worst severity
 * first within them. Resolved findings stay reachable through the filters,
 * because "this was fixed on the 4th and verified the same day" is the answer
 * to most questions a customer gets asked.
 */
export function FindingsScreen() {
  const findings = useFindings();
  const controls = useControls();
  const resources = useResources();
  const filters = useFindingFilters();

  const all = findings.data ?? [];
  const ctx = { controls: controls.data ?? [], resources: resources.data ?? [] };
  const visible = sortFindingsByAttention(
    filterFindings(
      all,
      {
        status: filters.status,
        severity: filters.severity,
        domain: filters.domain,
        search: filters.search,
      },
      ctx,
    ),
  );
  const openCount = all.filter(isFindingOpen).length;
  // AUD-27: export exactly the findings currently listed (after filters), from the same data.
  const exportVisible = (kind: "csv" | "json") => {
    const rows = findingRows(visible, resources.data ?? []);
    const now = new Date().toISOString();
    const stamp = now.slice(0, 10);
    if (kind === "csv") download(toCsv(rows), `tricognita-findings-${stamp}.csv`, "text/csv;charset=utf-8");
    else download(toJson(rows, now), `tricognita-findings-${stamp}.json`, "application/json");
  };
  // "No findings" only means "passing" for controls that were actually assessed.
  const notAssessed = (controls.data ?? []).filter((c) => c.status === "NOT_ASSESSED").length;
  const noFindingsDescription = !controls.data
    ? "No resource is currently recorded as failing a control."
    : notAssessed === 0
      ? "Every control in your baseline is passing or covered by an exception."
      : `No assessed resource is failing a control, but ${notAssessed} of ${controls.data.length} ${
          controls.data.length === 1 ? "control has" : "controls have"
        } not been assessed yet, so this is not a clean result.`;

  return (
    <VStack gap="lg">
      <PageHeader
        title="Findings"
        description="Each finding is one resource failing one control, with the steps that resolve it. This is not the scan result count: a scan counts every check on every resource."
        meta={
          findings.data ? (
            <span>
              {filters.isFiltered
                ? `${visible.length} of ${all.length} findings`
                : `${openCount} open of ${all.length} recorded`}
            </span>
          ) : null
        }
        actions={
          <>
            {filters.isFiltered ? (
              <Button variant="ghost" size="sm" onClick={filters.clear}>
                Clear filters
              </Button>
            ) : null}
            {findings.data && visible.length > 0 ? (
              <>
                <Button variant="secondary" size="sm" onClick={() => exportVisible("csv")}>
                  Export CSV
                </Button>
                <Button variant="secondary" size="sm" onClick={() => exportVisible("json")}>
                  Export JSON
                </Button>
              </>
            ) : null}
          </>
        }
      />

      <ResourceNamesNotice query={resources} />

      {findings.unavailable ? (
        <UnavailableState willShow="Every resource currently failing a control, with its severity and the steps to fix it." />
      ) : findings.isLoading ? (
        <VStack gap="md" aria-busy="true" aria-label="Loading findings">
          <Skeleton className="h-9 w-full" />
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </VStack>
      ) : findings.error ? (
        <ErrorState
          title="We could not load your findings"
          description="The request did not complete. Nothing in your cloud changed."
          detail={findings.error.message}
          action={
            <Button variant="secondary" size="sm" onClick={findings.refresh}>
              Try again
            </Button>
          }
        />
      ) : all.length === 0 ? (
        <EmptyState
          variant="bordered"
          title="No findings"
          description={noFindingsDescription}
        />
      ) : (
        <VStack gap="md">
          <FindingFilters
            findings={all}
            controls={ctx.controls}
            status={filters.status}
            severity={filters.severity}
            domain={filters.domain}
            search={filters.search}
            onStatusChange={filters.setStatus}
            onSeverityChange={filters.setSeverity}
            onDomainChange={filters.setDomain}
            onSearchChange={filters.setSearch}
          />
          <FindingsTable findings={visible} controls={ctx.controls} resources={ctx.resources} />
        </VStack>
      )}
    </VStack>
  );
}
