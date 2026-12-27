"use client";

import * as React from "react";
import Link from "next/link";
import useSWR from "swr";
import { AuthorizingState, Badge, Button, DataTable, EmptyState, HStack, NotAuthorizedState, PageHeader, Section, VStack } from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { isAbortError } from "@/lib/api/client";
import {
  K8S_COVERAGE_PATH,
  fetchK8sCoverage,
  formatRuleSeverity,
  formatScope,
  isPartialRuleNote,
  sectionCoverageState,
  type BenchmarkCoverage,
  type BenchmarkDocument,
  type CoveredSection,
  type NotCoveredEntry,
  type RuleCoverage,
} from "@/lib/api/k8s-coverage";
import { customRoleAllows } from "@/lib/custom-roles";
import type { Query } from "@/lib/data";
import { isNotImplemented } from "@/lib/data/types";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";
import { QueryBoundary } from "../../admin/QueryBoundary";
import { SeverityText } from "../../findings/FindingState";

const DESCRIPTION = "Which Kubernetes benchmark controls this scanner checks, which it checks only partly, and which are not checked.";

export function BenchmarkCoverageScreen() {
  const { role, customRole, isLoading } = useSession();
  const allowed =
    (canDo(role, "viewFindings") || canDo(role, "viewControls")) &&
    (!customRole || customRoleAllows(role ?? "", customRole, "GET", K8S_COVERAGE_PATH));

  const swr = useSWR<BenchmarkCoverage, Error>(allowed ? K8S_COVERAGE_PATH : null, fetchK8sCoverage, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });

  const error = swr.error && !isAbortError(swr.error) ? swr.error : undefined;
  const query: Query<BenchmarkCoverage> = {
    data: swr.data,
    isLoading: swr.isLoading,
    error,
    unavailable: isNotImplemented(error),
    refresh: () => {
      void swr.mutate().catch(() => {});
    },
  };

  if (isLoading) return <AuthorizingState />;

  return (
    <VStack gap="lg">
      <PageHeader
        breadcrumbs={[
          { label: "Kubernetes", href: "/dashboard/kubernetes" },
          { label: "Benchmark coverage" },
        ]}
        title="Benchmark coverage"
        description={DESCRIPTION}
        actions={
          <HStack gap="sm" wrap>
            <Link
              href="/dashboard/kubernetes/clusters"
              className="rounded-sm text-[var(--text-xs)] font-medium text-[var(--fg)] underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]"
            >
              Running clusters
            </Link>
            {allowed && swr.data !== undefined && (
              <Button variant="ghost" size="sm" onClick={query.refresh}>
                Refresh
              </Button>
            )}
          </HStack>
        }
      />
      {!allowed ? (
        <NotAuthorizedState subject="Kubernetes benchmark coverage" askWho="an administrator" />
      ) : (
        <QueryBoundary
          query={query}
          unavailableMessage="Kubernetes benchmark coverage is not available from this API yet."
        >
          {(data) => <CoverageBody data={data} />}
        </QueryBoundary>
      )}
    </VStack>
  );
}

function CoverageBody({ data }: { data: BenchmarkCoverage }) {
  if (data.documents.length === 0 && data.rules.length === 0) {
    return (
      <EmptyState
        variant="bordered"
        title="No benchmark coverage listed"
        description="The API did not return any benchmarks or rules. Nothing should be treated as checked."
      />
    );
  }

  const rulesById = new Map(data.rules.map((r) => [r.rule_id, r]));

  return (
    <VStack gap="lg">
      <p className="max-w-[75ch] break-words text-[var(--text-xs)] text-[var(--fg-muted)]">
        These mappings cover manifest and access-rights file checks only. Any control not listed as checked below — including live cluster flags,
        network policies, audit logging and runtime settings — is not checked by this scanner.
      </p>

      {data.documents.map((doc) => (
        <BenchmarkSection key={`${doc.name}@${doc.version}`} doc={doc} rulesById={rulesById} />
      ))}

      {data.rules.length > 0 && <RulesSection rules={data.rules} />}
    </VStack>
  );
}

function BenchmarkSection({ doc, rulesById }: { doc: BenchmarkDocument; rulesById: Map<string, RuleCoverage> }) {
  const coveredColumns: Column<CoveredSection>[] = [
    {
      id: "section",
      header: "Control",
      mobile: "title",
      cell: (sec) => {
        const state = sectionCoverageState(sec, doc, rulesById);
        return (
          <VStack gap="xs" className="min-w-0">
            <span className="break-words text-[var(--text-sm)] font-medium text-[var(--fg)]">{sec.section}</span>
            {sec.summary && <span className="break-words text-[var(--text-xs)] text-[var(--fg-muted)]">{sec.summary}</span>}
            {state.notes.map((note, i) => (
              <span key={i} className="break-words text-[var(--text-xs)] text-[var(--status-warning)]">{note}</span>
            ))}
          </VStack>
        );
      },
    },
    {
      id: "status",
      header: "Coverage",
      mobile: "status",
      cell: (sec) => {
        const state = sectionCoverageState(sec, doc, rulesById);
        return state.status === "partial" ? (
          <Badge intent="warning" size="xs">Partly checked</Badge>
        ) : (
          <Badge intent="success" size="xs">Checked by rule</Badge>
        );
      },
    },
    {
      id: "rules",
      header: "Rules",
      mobile: "supporting",
      cell: (sec) => (
        <span className="break-all font-mono text-[var(--text-xs)] text-[var(--fg)]">
          {sec.rule_ids.length > 0 ? sec.rule_ids.join(", ") : "None"}
        </span>
      ),
    },
  ];

  const notCoveredColumns: Column<NotCoveredEntry>[] = [
    {
      id: "section",
      header: "Section",
      mobile: "title",
      cell: (entry) => <span className="break-words text-[var(--text-sm)] font-medium text-[var(--fg)]">{entry.section}</span>,
    },
    {
      id: "status",
      header: "Coverage",
      mobile: "status",
      cell: () => <Badge intent="neutral" size="xs">Not checked</Badge>,
    },
    {
      id: "summary",
      header: "What is not checked",
      mobile: "supporting",
      cell: (entry) => <span className="break-words text-[var(--text-xs)] text-[var(--fg-muted)]">{entry.summary}</span>,
    },
  ];

  return (
    <Section
      title={doc.name}
      description={`Version ${doc.version}. All other controls in this benchmark are not checked by this scanner.`}
      actions={<Badge intent="neutral" size="sm" mono>{doc.version}</Badge>}
    >
      <VStack gap="md">
        {doc.covered.length === 0 ? (
          <EmptyState
            variant="bordered"
            title="No controls checked"
            description="No scanner rule maps to this benchmark version. All controls in it are not checked."
          />
        ) : (
          <DataTable
            caption={`${doc.name} ${doc.version} checked controls`}
            rows={doc.covered}
            columns={coveredColumns}
            getRowKey={(s) => s.section}
          />
        )}
        {doc.not_covered.length > 0 && (
          <details open className="rounded-[var(--radius-panel)] border border-[var(--border-subtle)] bg-[var(--surface-base)] p-3">
            <summary className="cursor-pointer text-[var(--text-xs)] font-medium text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]">
              {doc.not_covered.length} listed {doc.not_covered.length === 1 ? "section is" : "sections are"} not checked (all other controls are also not checked)
            </summary>
            <div className="mt-3">
              <DataTable
                caption={`${doc.name} ${doc.version} not checked sections`}
                rows={doc.not_covered}
                columns={notCoveredColumns}
                getRowKey={(e) => e.section}
              />
            </div>
          </details>
        )}
      </VStack>
    </Section>
  );
}

function ruleSectionsText(r: RuleCoverage): string {
  const parts: string[] = [];
  if (r.cis_kubernetes?.length) parts.push(`CIS K8s: ${r.cis_kubernetes.join(", ")}`);
  if (r.cis_eks?.length) parts.push(`CIS EKS: ${r.cis_eks.join(", ")}`);
  if (r.nsa_cisa?.length) parts.push(`NSA/CISA: ${r.nsa_cisa.join(", ")}`);
  return parts.length > 0 ? parts.join(" · ") : "Not mapped to a section";
}

function RulesSection({ rules }: { rules: RuleCoverage[] }) {
  const columns: Column<RuleCoverage>[] = [
    {
      id: "rule",
      header: "Rule",
      mobile: "title",
      cell: (r) => {
        const partial = isPartialRuleNote(r.note);
        return (
          <VStack gap="xs" className="min-w-0">
            <span className="break-words text-[var(--text-sm)] font-medium text-[var(--fg)]">
              <span className="font-mono">{r.rule_id}</span>: {r.title}
            </span>
            {partial && (
              <div>
                <Badge intent="warning" size="xs">Partly checked</Badge>
              </div>
            )}
            {r.note && (
              <span className={`break-words text-[var(--text-xs)] ${partial ? "text-[var(--status-warning)]" : "text-[var(--fg-muted)]"}`}>
                {r.note}
              </span>
            )}
          </VStack>
        );
      },
    },
    {
      id: "severity",
      header: "Severity",
      mobile: "status",
      cell: (r) => {
        const s = formatRuleSeverity(r.severity);
        return s === "unknown" ? "Unknown" : <SeverityText severity={s} />;
      },
    },
    { id: "scope", header: "Scope", mobile: "supporting", cell: (r) => formatScope(r.scope) },
    { id: "sections", header: "Benchmark sections", mobile: "supporting", cell: (r) => <span className="break-words">{ruleSectionsText(r)}</span> },
  ];

  return (
    <Section
      title="All scanner rules"
      description="Every workload and access-rights rule in this scanner, including rules with no mapped benchmark section."
    >
      <DataTable caption="All Kubernetes scanner rules" rows={rules} columns={columns} getRowKey={(r) => r.rule_id} />
    </Section>
  );
}
