"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import useSWR from "swr";
import { AuthorizingState, Button, Card, DataTable, DateTime, EmptyState, ErrorState, FilterBar, FilterChip, HStack, NotAuthorizedState, PageHeader, Section, Skeleton, VStack } from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { isAbortError, isDeniedError } from "@/lib/api/client";
import {
  IDENTITY_RISKS_PATH, RISK_LABEL, RISK_MEANING, categoryCount, categoryNote, emptyRisksText, fetchIdentityRisks,
  type IdentityRisk, type IdentityRisks, type RiskCategory,
} from "@/lib/api/identity-risk";
import { IDENTITIES_PATH, fetchIdentities, fetchIdentityDetail, identityPath } from "@/lib/api/security-graph";
import { useCloudAccounts } from "@/lib/data";
import { Loaded } from "@/lib/product/GraphShared";
import { IdentityDetailView, IdentityRanking } from "@/lib/product/IdentityAccessView";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";
import { SeverityText } from "../findings/FindingState";

const DESCRIPTION = "Users and roles in your connected AWS accounts, what they can do and which failing checks concern them.";

export function IdentityRiskScreen() {
  const { role, isLoading } = useSession();
  const identity = useSearchParams().get("identity");
  if (isLoading) return <AuthorizingState />;
  if (!canDo(role, "viewCloudResources")) {
    return (
      <VStack gap="lg">
        <PageHeader title="Identity risk" description={DESCRIPTION} />
        <NotAuthorizedState subject="identity risk" askWho="an administrator" />
      </VStack>
    );
  }
  if (identity) {
    return (
      <VStack gap="lg">
        <PageHeader title="Identity risk" description={DESCRIPTION} />
        <Link className="text-[var(--text-xs)] underline" href="/dashboard/identity-risk">Back to all identities</Link>
        <Loaded path={identityPath(identity)} fetcher={fetchIdentityDetail} what="this identity" missing="This identity is not there">
          {(data) => <IdentityDetailView data={data} />}
        </Loaded>
      </VStack>
    );
  }
  return <IdentityRiskList canOpenFindings={canDo(role, "viewFindings")} />;
}

function IdentityRiskList({ canOpenFindings }: { canOpenFindings: boolean }) {
  const [category, setCategory] = React.useState<RiskCategory | null>(null);
  const names = useCloudAccounts();
  const list = useSWR<IdentityRisks, Error>(IDENTITY_RISKS_PATH, fetchIdentityRisks, { revalidateOnFocus: false, shouldRetryOnError: false });
  const data = list.data;

  return (
    <VStack gap="lg">
      <PageHeader
        title="Identity risk"
        description={DESCRIPTION}
        actions={data && <Button variant="ghost" size="sm" onClick={() => void list.mutate()}>Refresh</Button>}
      />
      <Section title="Identities by risk" description="Each score is worked out by fixed rules from what a scan read. Open an identity to see why it has its score, what it can do and how to reduce it." spacing="sm">
        <Loaded path={IDENTITIES_PATH} fetcher={fetchIdentities} what="the identities">
          {(data) => <IdentityRanking data={data} />}
        </Loaded>
      </Section>
      <Section title="Failing identity checks" spacing="sm">
        {isDeniedError(list.error) ? (
          <ErrorState title="You do not have access to identity risk" description="Your account is not allowed to see this. Ask an administrator if you need it." />
        ) : data ? (
          <>
            {list.error && !isAbortError(list.error) && (
              <p role="alert" className="break-words text-[var(--text-xs)] text-[var(--fg)]">
                This could not be updated, so it may be out of date. {list.error.message}
              </p>
            )}
            <Risks data={data} category={category} setCategory={setCategory} canOpenFindings={canOpenFindings}
              nameOf={(r) => names.data?.find((a) => a.id === r.connectionId)?.alias || r.accountRef} />
          </>
        ) : list.error && !isAbortError(list.error) ? (
          <ErrorState
            title="We could not load identity risk"
            description="The request did not complete, so this is not an all-clear. Nothing in your cloud changed."
            detail={list.error.message}
            action={<Button variant="secondary" size="sm" onClick={() => void list.mutate()}>Try again</Button>}
          />
        ) : (
          <VStack gap="sm" aria-busy="true" aria-label="Loading identity risk">
            {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
          </VStack>
        )}
      </Section>
    </VStack>
  );
}

function Risks({ data, category, setCategory, canOpenFindings, nameOf }: {
  data: IdentityRisks;
  category: RiskCategory | null;
  setCategory: (c: RiskCategory | null) => void;
  canOpenFindings: boolean;
  nameOf: (r: IdentityRisk) => string;
}) {
  const rows = data.risks.filter((r) => !category || r.category === category);
  const found = category ? (data.categories.find((c) => c.category === category)?.found ?? 0) : data.total;
  const empty = emptyRisksText(data);
  const columns: Column<IdentityRisk>[] = [
    {
      id: "risk",
      header: "Risk",
      mobile: "title",
      cell: (r) => (
        <VStack gap="xs" className="min-w-0">
          <span className="break-words text-[var(--text-sm)] font-medium text-[var(--fg)]">{r.title}</span>
          <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">{RISK_LABEL[r.category]}</span>
        </VStack>
      ),
    },
    { id: "severity", header: "Severity", mobile: "status", cell: (r) => <SeverityText severity={r.severity} /> },
    { id: "resource", header: "Identity", mobile: "supporting", cell: (r) => <span className="break-all">{r.resource}</span> },
    { id: "account", header: "Account", mobile: "supporting", cell: nameOf },
    ...(canOpenFindings ? [{
      id: "open",
      header: "Finding",
      mobile: "supporting" as const,
      cell: (r: IdentityRisk) => (
        <Link className="underline" aria-label={`View findings: ${r.title}`}
href={`/dashboard/findings/${encodeURIComponent(r.id)}`}>
          View
        </Link>
      ),
    }] : []),
  ];

  if (data.accountsTotal === 0) return <EmptyState variant="bordered" title={empty.title} description={empty.description} />;
  return (
    <>
      <ul aria-label="Identity risk by category" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {data.categories.map((c) => (
          <li key={c.category}>
            <Card density="compact" className="h-full">
              <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">{RISK_LABEL[c.category]}</p>
              <p className="text-[var(--text-lg)] font-medium text-[var(--fg)]">{categoryCount(c)}</p>
              <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">{categoryNote(c, data.accountsTotal) ?? RISK_MEANING[c.category]}</p>
            </Card>
          </li>
        ))}
      </ul>
      <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
        {data.accountsAssessed < data.accountsTotal && `Identities were checked in ${data.accountsAssessed} of ${data.accountsTotal} accounts. `}
        {data.asOf && <>Check results are from each account&apos;s latest completed scan; the oldest was <DateTime value={data.asOf} variant="relative" />. </>}
        {data.excepted > 0 && `${data.excepted} more with an approved exception ${data.excepted === 1 ? "is" : "are"} not listed. `}
        This part comes from configuration checks. What each identity can really do is in the list above.
      </p>
      {data.total === 0 ? (
        <EmptyState variant="bordered" title={empty.title} description={empty.description} />
      ) : (
        <VStack gap="sm">
          <FilterBar label="Category">
            <FilterChip active={!category} onClick={() => setCategory(null)}>All</FilterChip>
            {data.categories.filter((c) => c.found > 0 || c.category === category).map((c) => (
              <FilterChip key={c.category} active={category === c.category} title={RISK_MEANING[c.category]} onClick={() => setCategory(c.category)}>
                {RISK_LABEL[c.category]}
              </FilterChip>
            ))}
          </FilterBar>
          {rows.length > 0 && <DataTable caption="Identity risks" rows={rows} columns={columns} getRowKey={(r) => r.id} />}
          <HStack gap="sm">
            <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">
              Showing {rows.length} of {found}{rows.length < found && ". Only the most severe are listed here; Findings has them all."}
            </span>
          </HStack>
        </VStack>
      )}
    </>
  );
}
