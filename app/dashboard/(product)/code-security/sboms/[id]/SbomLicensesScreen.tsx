"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import { QueryBoundary } from "@/app/dashboard/(product)/admin/QueryBoundary";
import { roleMayCallApi } from "@/lib/api-authz";
import {
  LICENSE_VERDICTS,
  VERDICT_LABEL,
  countForFilter,
  fetchSbomLicenses,
  sbomLicensesPath,
  type LicenseVerdict,
  type SbomLicensesPage,
} from "@/lib/api/code-licenses";
import { SCAN_ID } from "@/lib/api/code-scans";
import type { Query } from "@/lib/data";
import { isNotImplemented } from "@/lib/data/types";
import { SbomLicenseCounts, SbomLicensesTableView, SbomPolicyStatusNote } from "@/lib/product/CodeLicenses";
import {
  AuthorizingState,
  EmptyState,
  FilterBar,
  FilterChip,
  NotAuthorizedState,
  PageHeader,
  Pagination,
  VStack,
} from "@/lib/ui";
import { useSession } from "@/lib/use-session";

const BASE_CRUMBS = [
  { label: "Code security", href: "/dashboard/code-security" },
  { label: "Software components", href: "/dashboard/code-security/components" },
];
const once = { revalidateOnFocus: false, shouldRetryOnError: false };

const CHIP_INTENT: Record<LicenseVerdict, "success" | "danger" | "warning" | "neutral"> = {
  allowed: "success",
  forbidden: "danger",
  review: "warning",
  unknown: "neutral",
};

export function SbomLicensesScreen({ sbomId }: { sbomId: string }) {
  const { role, isLoading } = useSession();
  if (isLoading) return <AuthorizingState />;
  if (!roleMayCallApi(role, `/api/code/sboms/${encodeURIComponent(sbomId)}/licenses`, "GET")) {
    return (
      <VStack gap="lg">
        <PageHeader title="Licences" breadcrumbs={[...BASE_CRUMBS, { label: "Component list" }]} />
        <NotAuthorizedState subject="component licences" askWho="an administrator" />
      </VStack>
    );
  }
  return <SbomLicensesView sbomId={sbomId} />;
}

function SbomLicensesView({ sbomId }: { sbomId: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const rawStatus = params.get("status") ?? "";
  const status: LicenseVerdict | "" = (LICENSE_VERDICTS as readonly string[]).includes(rawStatus)
    ? (rawStatus as LicenseVerdict)
    : "";

  const [cursorStack, setCursorStack] = React.useState<string[]>([]);
  const cursor = cursorStack.length > 0 ? cursorStack[cursorStack.length - 1] : null;
  const valid = SCAN_ID.test(sbomId);
  const path = valid ? sbomLicensesPath(sbomId, { status, cursor }) : null;

  const swr = useSWR<SbomLicensesPage, Error>(path, fetchSbomLicenses, once);

  if (!valid || isNotImplemented(swr.error)) {
    return (
      <VStack gap="lg">
        <PageHeader title="Licences" breadcrumbs={[...BASE_CRUMBS, { label: "Component list" }]} />
        <EmptyState
          variant="bordered"
          title="This component list was not found"
          description="It does not exist, or it belongs to another organisation."
        />
      </VStack>
    );
  }

  const setStatus = (nextStatus: LicenseVerdict | "") => {
    setCursorStack([]);
    const next = new URLSearchParams(params.toString());
    if (nextStatus) next.set("status", nextStatus);
    else next.delete("status");
    router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
  };

  const query: Query<SbomLicensesPage> = {
    data: swr.data,
    isLoading: swr.isLoading,
    error: swr.error,
    unavailable: false,
    refresh: () => void swr.mutate(),
  };

  const title = swr.data?.sbom_name ? `${swr.data.sbom_name}` : "Component list";
  const crumbs = [...BASE_CRUMBS, { label: title }, { label: "Licences" }];

  return (
    <VStack gap="lg">
      <PageHeader title={title} description="Licences" breadcrumbs={crumbs} />
      <QueryBoundary query={query} unavailableMessage="Licences for this component list.">
        {(data) => {
          const filtered = status !== "";
          return (
            <VStack gap="lg">
              <SbomPolicyStatusNote data={data} />
              <SbomLicenseCounts data={data} />

              <FilterBar label="Filter by result">
                <FilterChip active={status === ""} count={data.total} onClick={() => setStatus("")}>
                  All
                </FilterChip>
                {(["forbidden", "review", "unknown", "allowed"] as const).map((v) => (
                  <FilterChip
                    key={v}
                    active={status === v}
                    intent={CHIP_INTENT[v]}
                    count={data.counts[v]}
                    onClick={() => setStatus(v)}
                  >
                    {VERDICT_LABEL[v]}
                  </FilterChip>
                ))}
              </FilterBar>

              <SbomLicensesTableView components={data.components} filtered={filtered} />

              <Pagination
                shown={data.components.length}
                total={countForFilter(data, status)}
                hasNext={data.next_cursor !== null}
                hasPrevious={cursorStack.length > 0}
                onNext={() => {
                  if (data.next_cursor) setCursorStack((prev) => [...prev, data.next_cursor as string]);
                }}
                onPrevious={() => setCursorStack((prev) => prev.slice(0, -1))}
                itemLabel="components"
              />
            </VStack>
          );
        }}
      </QueryBoundary>
    </VStack>
  );
}
