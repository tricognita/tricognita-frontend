"use client";

import * as React from "react";
import Link from "next/link";
import { Button, DateTime, EmptyState, ErrorState, FilterBar, FilterChip, PageHeader, Skeleton, VStack } from "@/lib/ui";
import { API_FINDING_STATUSES, API_SEVERITIES } from "@/lib/api/current-findings";
import { useCloudAccounts } from "@/lib/data";
import { assignedLabel } from "@/lib/api/finding-ownership";
import { FindingDue } from "@/lib/product/FindingDue";
import { FindingState, SeverityText } from "./FindingState";
import { RunScan } from "./RunScan";
import { useCurrentFindingFilters } from "./useCurrentFindingFilters";
import { useFindingsList } from "./useFindingsList";

const STATUS_LABEL = { open: "Open", fixed: "Fixed", not_assessed: "Not assessed", excepted: "Excepted" } as const;
const INPUT = "rounded-[var(--radius-tight)] border border-[var(--border)] bg-transparent px-2 py-1 text-[var(--text-xs)]";

/**
 * Every check a scan recorded, from GET /api/findings, one request per page. The control findings are the other view.
 * A failed request is an error state, never "no findings"; not-assessed findings say why and are never shown as passing.
 */
export function CurrentFindingsScreen() {
  const filters = useCurrentFindingFilters();
  const list = useFindingsList(filters.query, filters.key);
  const accounts = useCloudAccounts();
  const [search, setSearch] = React.useState(filters.search);
  React.useEffect(() => setSearch(filters.search), [filters.search]);

  return (
    <VStack gap="lg">
      <PageHeader
        title="Findings"
        description="Each finding is one resource failing (or not yet assessed for) one check, with the steps that resolve it."
        meta={list.asOf ? <span>As of <DateTime value={list.asOf} variant="relative" /></span> : null}
        actions={
          <VStack gap="xs">
            {filters.isFiltered && (
              <Button variant="ghost" size="sm" onClick={filters.clear}>
                Clear filters
              </Button>
            )}
            <RunScan accounts={accounts.data ?? []} onQueued={list.refresh} />
          </VStack>
        }
      />

      <VStack gap="sm">
        <FilterBar label="Status">
          {API_FINDING_STATUSES.map((s) => (
            <FilterChip key={s} active={filters.status === s} onClick={() => filters.set("status", s === "open" ? null : s)} count={list.counts ? list.counts[s] : undefined}>
              {STATUS_LABEL[s]}
            </FilterChip>
          ))}
        </FilterBar>
        <FilterBar label="Severity">
          <FilterChip active={!filters.severity} onClick={() => filters.set("severity", null)}>All</FilterChip>
          {API_SEVERITIES.map((s) => (
            <FilterChip key={s} active={filters.severity === s} onClick={() => filters.set("severity", s)}>
              {s}
            </FilterChip>
          ))}
        </FilterBar>
        <FilterBar label="Ownership">
          <FilterChip active={!filters.owner} onClick={() => filters.set("owner", null)}>Anyone</FilterChip>
          <FilterChip active={filters.owner === "me"} onClick={() => filters.set("owner", "me")}>Assigned to me</FilterChip>
          <FilterChip active={filters.owner === "none"} onClick={() => filters.set("owner", "none")}>Unassigned</FilterChip>
          <FilterChip active={filters.overdue} onClick={() => filters.set("overdue", filters.overdue ? null : "true")}>Overdue</FilterChip>
        </FilterBar>
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            // Enter does not leave the box, so its own onBlur has not run.
            const form = new FormData(e.currentTarget);
            filters.set("control", String(form.get("control") ?? "").trim() || null);
            filters.set("check", String(form.get("check") ?? "").trim() || null);
            filters.set("q", search.trim().slice(0, 100) || null);
          }}
        >
          <select aria-label="Account" value={filters.account} onChange={(e) => filters.set("account", e.target.value || null)} className={INPUT}>
            <option value="">All accounts</option>
            {(accounts.data ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.alias} · {a.accountIdMasked}
              </option>
            ))}
          </select>
          <input
            aria-label="Control id"
            name="control"
            placeholder="Control (e.g. TC-IAM-01)"
            defaultValue={filters.control}
            key={`c-${filters.control}`}
            maxLength={128}
            onBlur={(e) => filters.set("control", e.target.value.trim() || null)}
            className={INPUT}
          />
          <input
            aria-label="Check id"
            name="check"
            placeholder="Check id"
            defaultValue={filters.check}
            key={`k-${filters.check}`}
            maxLength={128}
            onBlur={(e) => filters.set("check", e.target.value.trim() || null)}
            className={INPUT}
          />
          <input
            aria-label="Search"
            placeholder="Search title or check"
            value={search}
            maxLength={100}
            onChange={(e) => setSearch(e.target.value)}
            className={`${INPUT} min-w-[14rem]`}
          />
          <Button type="submit" size="sm" variant="ghost">
            Search
          </Button>
        </form>
      </VStack>

      {list.isLoading ? (
        <VStack gap="md" aria-busy="true" aria-label="Loading findings">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </VStack>
      ) : list.error ? (
        <ErrorState
          title="We could not load your findings"
          description="The request did not complete, so this is not an empty list. Nothing in your cloud changed."
          detail={list.error.message}
          action={
            <Button variant="secondary" size="sm" onClick={list.refresh}>
              Try again
            </Button>
          }
        />
      ) : list.items.length === 0 ? (
        <EmptyState
          variant="bordered"
          title={filters.isFiltered ? "No findings match these filters" : `No ${STATUS_LABEL[filters.status].toLowerCase()} findings`}
          description="The API answered and returned none. Run a scan if the account has not been assessed yet."
        />
      ) : (
        <VStack gap="sm">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[var(--text-sm)]">
              <thead className="text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]">
                <tr>
                  <th className="py-2 pr-3">Check / control</th>
                  <th className="pr-3">Severity</th>
                  <th className="pr-3">Status</th>
                  <th className="pr-3">Owner</th>
                  <th className="hidden pr-3 sm:table-cell">Due</th>
                  <th className="pr-3">Account</th>
                  <th className="pr-3">Resource</th>
                  <th className="pr-3">First seen</th>
                  <th>Last seen</th>
                </tr>
              </thead>
              <tbody>
                {list.items.map((f) => (
                  <tr key={f.id} className="border-t border-[var(--border)] align-top">
                    <td className="py-2 pr-3">
                      <Link href={`/dashboard/findings/${encodeURIComponent(f.id)}`} className="underline underline-offset-2">
                        {f.title || f.checkId}
                      </Link>
                      <div className="font-mono text-[10px] text-[var(--fg-subtle)]">
                        {f.checkId}
                        {f.controlId ? ` · ${f.controlId}` : ""}
                      </div>
                      {/* On a phone the later columns are off screen. */}
                      {(f.sla || f.ownership?.due_date) && (
                        <div className="mt-1 text-[var(--text-xs)] sm:hidden">
                          <span className="text-[var(--fg-muted)]">Due</span>
                          <FindingDue ownership={f.ownership ?? null} sla={f.sla ?? null} />
                        </div>
                      )}
                    </td>
                    <td className="pr-3"><SeverityText severity={f.severity} /></td>
                    <td className="pr-3"><FindingState finding={f} /></td>
                    <td className="pr-3 text-[var(--text-xs)]">{assignedLabel(f.assigned)}{f.assigned?.source === "rule" && <span className="block text-[var(--fg-muted)]">By rule</span>}</td>
                    <td className="hidden pr-3 text-[var(--text-xs)] sm:table-cell">
                      {f.sla || f.ownership?.due_date ? <FindingDue ownership={f.ownership ?? null} sla={f.sla ?? null} /> : "—"}
                    </td>
                    <td className="pr-3 font-mono text-[var(--text-xs)]">{f.account.ref}</td>
                    <td className="pr-3">
                      <div>{f.resource.label || "Account-level"}</div>
                      <div className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                        {[f.resource.type, f.resource.region].filter(Boolean).join(" · ")}
                      </div>
                    </td>
                    <td className="pr-3"><DateTime value={f.firstSeenAt} variant="relative" /></td>
                    <td><DateTime value={f.lastSeenAt} variant="relative" /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">
              Showing {list.items.length}
              {list.counts ? ` of ${list.counts[filters.status]} ${STATUS_LABEL[filters.status].toLowerCase()}` : ""}
            </span>
            {list.hasMore && (
              <Button size="sm" variant="secondary" loading={list.isLoadingMore} onClick={list.loadMore}>
                Load more
              </Button>
            )}
            {list.loadMoreError && (
              <span role="alert" className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                The next page could not be loaded: {list.loadMoreError.message}
              </span>
            )}
          </div>
        </VStack>
      )}
    </VStack>
  );
}
