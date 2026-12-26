"use client";

import * as React from "react";
import Link from "next/link";
import { DataTable, EmptyState, FilterBar, FilterChip, VStack } from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { DATA_KIND_LABEL, DATA_STORES_PATH, EXPOSURE_LABEL, emptyText, fetchDataStores, type DataStore, type DataStores } from "@/lib/api/cloud-views";
import { SeverityText } from "../findings/FindingState";
import { CloudView, CoverageNote } from "../_cloud/CloudView";

export function DataSecurityScreen() {
  return (
    <CloudView title="Data security" description="Data stores in your connected AWS accounts: what kind of data they seem to hold and what is wrong with them." path={DATA_STORES_PATH} fetcher={fetchDataStores}>
      {(data) => <Stores data={data} />}
    </CloudView>
  );
}

const FILTERS: Array<[string, string, (s: DataStore) => boolean]> = [
  ["public", "Open to the public", (s) => s.exposure === "public_exposure"],
  ["sensitive", "Sensitive data", (s) => s.sensitivity === "critical" || s.sensitivity === "high"],
  ["unknown", "Not classified", (s) => s.sensitivity === null],
];

const COLUMNS: Column<DataStore>[] = [
  {
    id: "name", header: "Data store", mobile: "title",
    cell: (s) => (
      <VStack gap="xs" className="min-w-0">
        <span className="break-all text-[var(--text-sm)] font-medium text-[var(--fg)]">{s.name}</span>
        <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">{[s.type, s.region].filter(Boolean).join(", ")}</span>
      </VStack>
    ),
  },
  { id: "sensitivity", header: "Sensitivity", mobile: "status", cell: (s) => (s.sensitivity ? <SeverityText severity={s.sensitivity} /> : "Not known") },
  { id: "kind", header: "Kind of data", mobile: "supporting", cell: (s) => (s.kind ? (DATA_KIND_LABEL[s.kind] ?? s.kind) : "Not classified") },
  { id: "exposure", header: "Worst problem", mobile: "supporting", cell: (s) => EXPOSURE_LABEL[s.exposure] ?? s.exposure },
  { id: "account", header: "Account", mobile: "supporting", cell: (s) => s.accountRef || "Not recorded" },
];

function Stores({ data }: { data: DataStores }) {
  const [filter, setFilter] = React.useState<string | null>(null);
  const test = FILTERS.find(([id]) => id === filter)?.[2];
  const rows = test ? data.stores.filter(test) : data.stores;
  const empty = emptyText(data, "data stores with problems", "data stores");
  return (
    <>
      <CoverageNote c={data} checked="Data stores">
        A store is listed when a check failed on it or its data was classified. Data is classified by the names of buckets, folders and columns, and by Amazon Macie
        where it is on; the content itself is not read, so &ldquo;not classified&rdquo; does not mean harmless.
      </CoverageNote>
      {data.stores.length === 0 ? (
        <EmptyState variant="bordered" title={empty.title} description={empty.description} />
      ) : (
        <VStack gap="sm">
          <FilterBar label="Show">
            <FilterChip active={!filter} onClick={() => setFilter(null)}>All</FilterChip>
            {FILTERS.map(([id, label, is]) => (
              <FilterChip key={id} active={filter === id} onClick={() => setFilter(id)}>{`${label} (${data.stores.filter(is).length})`}</FilterChip>
            ))}
          </FilterBar>
          {rows.length > 0 ? <DataTable caption="Data stores" rows={rows} columns={COLUMNS} getRowKey={(s) => s.key} />
            : <EmptyState title="No listed data store matches" description="Choose another filter to see the rest." />}
          <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
            Showing {rows.length} of {data.stores.length}. See <Link className="underline" href="/dashboard/findings">Findings</Link> for every failed check and how to fix it.
          </p>
        </VStack>
      )}
    </>
  );
}
