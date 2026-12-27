"use client";

import * as React from "react";
import Link from "next/link";
import useSWR from "swr";
import {
  AuthorizingState,
  Badge,
  Button,
  Card,
  DataTable,
  DateTime,
  EmptyState,
  HStack,
  NotAuthorizedState,
  PageHeader,
  Section,
  VStack,
} from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { isAbortError } from "@/lib/api/client";
import {
  K8S_CLUSTERS_PATH,
  clusterNotCheckedText,
  clusterProblemTotal,
  clusterStatusDisplay,
  fetchK8sClusters,
  normalizeSeverityCounts,
  type K8sCluster,
  type K8sClustersResponse,
} from "@/lib/api/k8s-clusters";
import { customRoleAllows } from "@/lib/custom-roles";
import type { Query } from "@/lib/data";
import { isNotImplemented } from "@/lib/data/types";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";
import { QueryBoundary } from "../../admin/QueryBoundary";
import { SeverityText } from "../../findings/FindingState";

const DESCRIPTION = "Latest workload and access-rights checks sent by your running Kubernetes clusters.";
const LINK_CLS =
  "rounded-sm text-[var(--fg)] underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]";
const CODE_BLOCK_CLS =
  "overflow-x-auto rounded-[var(--radius-tight)] border border-[var(--border-subtle)] bg-[var(--surface-base)] p-2.5 font-mono text-[var(--text-xs)] text-[var(--fg)]";

export function KubernetesClustersScreen() {
  const { role, customRole, isLoading } = useSession();
  const allowed =
    (canDo(role, "viewFindings") || canDo(role, "viewControls")) &&
    (!customRole || customRoleAllows(role ?? "", customRole, "GET", K8S_CLUSTERS_PATH));

  const swr = useSWR<K8sClustersResponse, Error>(allowed ? K8S_CLUSTERS_PATH : null, fetchK8sClusters, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });

  const error = swr.error && !isAbortError(swr.error) ? swr.error : undefined;
  const query: Query<K8sClustersResponse> = {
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
          { label: "Running clusters" },
        ]}
        title="Running clusters"
        description={DESCRIPTION}
        actions={
          <HStack gap="sm" wrap>
            <Link href="/dashboard/kubernetes/coverage" className={`${LINK_CLS} text-[var(--text-xs)] font-medium`}>
              Benchmark coverage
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
        <NotAuthorizedState subject="running Kubernetes clusters" askWho="an administrator" />
      ) : (
        <QueryBoundary
          query={query}
          unavailableMessage="Running Kubernetes cluster reports are not available from this API yet."
        >
          {(data) => <ClustersBody data={data} />}
        </QueryBoundary>
      )}
    </VStack>
  );
}

function ClustersBody({ data }: { data: K8sClustersResponse }) {
  const staleHours = data.stale_after_hours;
  if (data.clusters.length === 0) {
    return <SetupEmptyState />;
  }

  const columns: Column<K8sCluster>[] = [
    {
      id: "cluster",
      header: "Cluster",
      mobile: "title",
      cell: (c) => (
        <VStack gap="xs" className="min-w-0">
          <span className="break-all text-[var(--text-sm)] font-medium text-[var(--fg)]">{c.cluster}</span>
          <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">
            Last run: {c.last_run ? <DateTime value={c.last_run.checked_at} variant="both" className="text-[var(--fg)]" /> : "none recorded"}
          </span>
        </VStack>
      ),
    },
    {
      id: "status",
      header: "Status",
      mobile: "status",
      cell: (c) => {
        const display = clusterStatusDisplay(c);
        return (
          <Badge intent={display.intent} size="xs">
            {display.label}
          </Badge>
        );
      },
    },
    {
      id: "objects",
      header: "Objects",
      mobile: "supporting",
      cell: ({ last_run: run }) => !run ? <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">Not known</span> : (
        <VStack gap="xs" className="min-w-0">
          <span className="break-words text-[var(--text-xs)] text-[var(--fg)]">
            <span className="tabular-nums">{run.objects_checked}</span> checked ·{" "}
            <span className="tabular-nums">{run.not_checked}</span> not checked
          </span>
          {run.not_checked_items.length > 0 && (
            <details className="rounded-[var(--radius-tight)] border border-[var(--border-subtle)] bg-[var(--surface-base)] p-2">
              <summary className="cursor-pointer rounded-sm text-[var(--text-xs)] font-medium text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]">
                Show not checked ({run.not_checked_items.length})
              </summary>
              <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[var(--text-xs)] text-[var(--fg-muted)]">
                {run.not_checked_items.map((item, idx) => (
                  <li key={`${item.kind ?? ""}:${item.name ?? ""}:${idx}`} className="break-words">
                    {clusterNotCheckedText(item)}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </VStack>
      ),
    },
    {
      id: "problems",
      header: "Open problems",
      mobile: "supporting",
      cell: (c) => {
        const counts = normalizeSeverityCounts(c.findings);
        const total = clusterProblemTotal(counts);
        if (total === 0) {
          return <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">0 reported</span>;
        }
        return (
          <div className="flex flex-wrap items-center gap-2 text-[var(--text-xs)]">
            {counts.critical > 0 && (
              <span className="inline-flex items-center gap-1 tabular-nums">
                <SeverityText severity="critical" /> {counts.critical}
              </span>
            )}
            {counts.high > 0 && (
              <span className="inline-flex items-center gap-1 tabular-nums">
                <SeverityText severity="high" /> {counts.high}
              </span>
            )}
            {counts.medium > 0 && (
              <span className="inline-flex items-center gap-1 tabular-nums">
                <SeverityText severity="medium" /> {counts.medium}
              </span>
            )}
            {counts.low > 0 && (
              <span className="inline-flex items-center gap-1 tabular-nums">
                <SeverityText severity="low" /> {counts.low}
              </span>
            )}
            {counts.unknown > 0 && (
              <span className="inline-flex items-center gap-1 tabular-nums text-[var(--fg-muted)]">
                <Badge intent="neutral" size="xs">unknown</Badge> {counts.unknown}
              </span>
            )}
          </div>
        );
      },
    },
  ];

  return (
    <VStack gap="lg">
      <p className="max-w-[75ch] break-words text-[var(--text-xs)] text-[var(--fg-muted)]">
        Clusters that have not reported a run within {staleHours} hours are marked out of date. Tricognita gets no access to your cluster, and Kubernetes Secret objects are never read. Object settings are sent, including plain environment values.
      </p>
      <Section
        title="Reported clusters"
        description="Each cluster shows its latest uploaded check. Partial or out-of-date results are not an all-clear."
      >
        <DataTable
          caption="Running Kubernetes clusters"
          rows={data.clusters}
          columns={columns}
          getRowKey={(c) => c.cluster}
        />
      </Section>
      {data.truncated && (
        <p role="status" className="text-[var(--text-xs)] text-[var(--fg-muted)]">
          Showing the first {data.count} clusters. There are more.
        </p>
      )}
    </VStack>
  );
}

function SetupEmptyState() {
  return (
    <VStack gap="md">
      <EmptyState
        variant="bordered"
        title="No running clusters reported yet"
        description="Nothing has been sent from a cluster, so nothing is known about running workloads or access rights."
      />
      <Card>
        <VStack gap="md">
          <div className="min-w-0">
            <h2 className="text-[var(--text-sm)] font-semibold text-[var(--fg)]">Set up cluster reporting</h2>
            <p className="mt-1 max-w-[75ch] break-words text-[var(--text-xs)] text-[var(--fg-muted)]">
              Tricognita gets no access to your cluster. The collector runs inside your cluster (or from your own machine) and sends object settings, including plain environment values. Kubernetes Secret objects are never read, so keep passwords there and not in plain environment values.
            </p>
          </div>
          <ol className="list-decimal space-y-4 pl-5 text-[var(--text-xs)] text-[var(--fg)]">
            <li className="space-y-1 break-words">
              <p className="font-medium">Create an API key with <code className="font-mono">scan:write</code></p>
              <p className="text-[var(--fg-muted)]">
                An administrator creates this key on the{" "}
                <Link href="/dashboard/admin/api-keys" className={LINK_CLS}>
                  API keys
                </Link>{" "}
                page. Keep the key value safe when it is shown.
              </p>
            </li>
            <li className="space-y-1.5 break-words">
              <p className="font-medium">Create the Secret in your cluster</p>
              <pre className={CODE_BLOCK_CLS}>
                <code>{`kubectl create namespace tricognita-collector\nkubectl -n tricognita-collector create secret generic tricognita-api-key \\\n  --from-literal=api-key="YOUR_API_KEY"`}</code>
              </pre>
            </li>
            <li className="space-y-1.5 break-words">
              <p className="font-medium">Apply the collector manifest</p>
              <p className="text-[var(--fg-muted)]">
                Follow the README in the folder <code className="font-mono text-[var(--fg)]">deploy/kubernetes</code>: set your cluster name and the two container images, then apply it:
              </p>
              <pre className={CODE_BLOCK_CLS}>
                <code>kubectl apply -f deploy/kubernetes/tricognita-collector.yaml</code>
              </pre>
            </li>
            <li className="space-y-1.5 break-words">
              <p className="font-medium">Or run once by hand with the command line tool</p>
              <pre className={CODE_BLOCK_CLS}>
                <code>{`kubectl get deploy,ds,sts,job,cronjob,pod,roles,clusterroles,rolebindings,clusterrolebindings -A -o json \\\n  | tricognita-cli k8s-audit --cluster NAME --complete --file -`}</code>
              </pre>
              <p className="text-[var(--fg-muted)]">
                Replace <code className="font-mono text-[var(--fg)]">NAME</code> with your cluster name. The command reads from standard input (<code className="font-mono text-[var(--fg)]">-</code>) and never reads Kubernetes <code className="font-mono text-[var(--fg)]">Secret</code> objects.
              </p>
            </li>
          </ol>
        </VStack>
      </Card>
    </VStack>
  );
}
