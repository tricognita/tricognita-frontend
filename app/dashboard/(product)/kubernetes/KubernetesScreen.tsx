"use client";

import * as React from "react";
import Link from "next/link";
import { Badge, Card, DataTable, EmptyState, Section, VStack } from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import {
  KUBERNETES_PATH,
  MANIFEST_MAX_BYTES,
  checkWorkloadFile,
  emptyText,
  fetchKubernetes,
  type AuditFinding,
  type FileCheck,
  type Kubernetes,
  type KubernetesFinding,
} from "@/lib/api/cloud-views";
import { customRoleAllows } from "@/lib/custom-roles";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";
import { SeverityText } from "../findings/FindingState";
import { CloudView, CoverageNote } from "../_cloud/CloudView";
import { RbacDetails } from "./RbacDetails";

export function KubernetesScreen() {
  const { role, customRole } = useSession();
  // The roles the Go API gives its operator tier; a custom role needs the route itself.
  const mayCheck = canDo(role, "runVerification") && (!customRole || customRoleAllows(role ?? "", customRole, "POST", "/api/k8s/audit"));
  return (
    <CloudView title="Kubernetes security" description="Failed checks on your Amazon EKS clusters and on workload and access-rights files you check here." path={KUBERNETES_PATH} fetcher={fetchKubernetes}>
      {(data, reload) => <Lists data={data} reload={reload} mayCheck={mayCheck} />}
    </CloudView>
  );
}

function columns(where: "eks" | "file"): Column<KubernetesFinding>[] {
  return [
    {
      id: "title", header: "Problem", mobile: "title",
      cell: (f) => (
        <VStack gap="xs" className="min-w-0">
          <span className="break-words text-[var(--text-sm)] font-medium text-[var(--fg)]">{f.title}</span>
          {f.fix && <span className="break-words text-[var(--text-xs)] text-[var(--fg-muted)]">Fix: {f.fix}</span>}
          {f.rbac && <RbacDetails rbac={f.rbac} />}
        </VStack>
      ),
    },
    { id: "severity", header: "Severity", mobile: "status", cell: (f) => (f.severity === "unknown" ? "Unknown" : <SeverityText severity={f.severity} />) },
    { id: "resource", header: where === "eks" ? "Cluster" : "Resource", mobile: "supporting", cell: (f) => <span className="break-all">{f.resource}</span> },
    where === "eks"
      ? { id: "account", header: "Account", mobile: "supporting", cell: (f) => f.accountRef || "Not recorded" }
      : { id: "namespace", header: "Namespace", mobile: "supporting", cell: (f) => f.namespace || "Cluster-wide / none" },
  ];
}

const AUDIT_COLUMNS: Column<AuditFinding>[] = [
  {
    id: "title", header: "Problem", mobile: "title",
    cell: (f) => (
      <VStack gap="xs" className="min-w-0">
        <span className="break-words text-[var(--text-sm)] font-medium text-[var(--fg)]">
          {f.ruleId ? `${f.ruleId}: ${f.title}` : f.title}
        </span>
        {f.fix && <span className="break-words text-[var(--text-xs)] text-[var(--fg-muted)]">Fix: {f.fix}</span>}
        {f.rbac && <RbacDetails rbac={f.rbac} />}
      </VStack>
    ),
  },
  { id: "severity", header: "Severity", mobile: "status", cell: (f) => (f.severity === "unknown" ? "Unknown" : <SeverityText severity={f.severity} />) },
  {
    id: "resource", header: "Resource", mobile: "supporting",
    cell: (f) => <span className="break-all">{[f.resourceKind, f.resource].filter(Boolean).join("/") || "Not given"}</span>,
  },
  { id: "namespace", header: "Namespace", mobile: "supporting", cell: (f) => f.namespace || "Cluster-wide / none" },
];

function Lists({ data, reload, mayCheck }: { data: Kubernetes; reload: () => void; mayCheck: boolean }) {
  const eks = data.findings.filter((f) => f.source === "eks");
  const file = data.findings.filter((f) => f.source === "file");
  const empty = emptyText(data, "EKS problems", "EKS clusters");
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CoverageNote c={data} checked="EKS settings">
          {data.clusters > 0 ? `${data.clusters} EKS ${data.clusters === 1 ? "resource is" : "resources are"} in your inventory. ` : "No EKS cluster is in your inventory. "}
          A cloud scan checks the settings of a cluster, not the workloads or RBAC rules inside it.
        </CoverageNote>
        <div className="flex shrink-0 flex-wrap items-center gap-3">
          <Link
            href="/dashboard/kubernetes/clusters"
            className="shrink-0 rounded-sm text-[var(--text-xs)] font-medium text-[var(--fg)] underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]"
          >
            Running clusters
          </Link>
          <Link
            href="/dashboard/kubernetes/coverage"
            className="shrink-0 rounded-sm text-[var(--text-xs)] font-medium text-[var(--fg)] underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]"
          >
            Benchmark coverage
          </Link>
        </div>
      </div>
      <Section title="EKS clusters" description="From the scans of your connected accounts.">
        {eks.length === 0 ? <EmptyState variant="bordered" title={empty.title} description={empty.description} />
          : <DataTable caption="EKS problems" rows={eks} columns={columns("eks")} getRowKey={(f) => f.key} />}
      </Section>
      <Section title="Workload and access-rights files" description="The last result for every workload or RBAC object checked from a file. Checking an object again replaces its result.">
        <VStack gap="md">
          {mayCheck && <FileForm onChecked={reload} />}
          {file.length === 0 ? (
            <EmptyState variant="bordered" title="No problems from uploaded files" description="Either no file was checked yet or the checked objects passed. Objects that were never checked are not known." />
          ) : (
            <DataTable caption="Problems in workload and access-rights files" rows={file} columns={columns("file")} getRowKey={(f) => f.key} />
          )}
        </VStack>
      </Section>
    </>
  );
}

function FileForm({ onChecked }: { onChecked: () => void }) {
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState<FileCheck | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  async function choose(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    setResult(null);
    setError(null);
    if (file.size > MANIFEST_MAX_BYTES) {
      setError("This file is larger than 1 MB. Export one namespace at a time or split the resource kinds into separate files.");
    } else {
      setBusy(true);
      try {
        setResult(await checkWorkloadFile(await file.text()));
        onChecked();
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setBusy(false);
      }
    }
    input.value = ""; // so the same file can be chosen again
  }

  return (
    <Card>
      <VStack gap="sm">
        <label htmlFor="workload-file" className="text-[var(--text-sm)] font-medium text-[var(--fg)]">Check a workload or access-rights file</label>
        <p id="workload-file-help" className="break-words text-[var(--text-xs)] text-[var(--fg-muted)]">
          Export your workloads with{" "}
          <code className="break-all font-mono text-[var(--fg)]">kubectl get deploy,ds,sts,job,cronjob,pod -n example -o json</code>.{" "}
          You can also send <code className="font-mono text-[var(--fg)]">Role</code>,{" "}
          <code className="font-mono text-[var(--fg)]">ClusterRole</code>,{" "}
          <code className="font-mono text-[var(--fg)]">RoleBinding</code> and{" "}
          <code className="font-mono text-[var(--fg)]">ClusterRoleBinding</code> objects exported with{" "}
          <code className="break-all font-mono text-[var(--fg)]">kubectl get roles,clusterroles,rolebindings,clusterrolebindings -A -o json</code>.{" "}
          Choose the JSON file (up to 1 MB). It is sent to Tricognita to be checked; the problems found are saved, the file is not. Remove secrets from it first.
        </p>
        <input
          id="workload-file"
          type="file"
          accept=".json,application/json"
          aria-describedby="workload-file-help"
          disabled={busy}
          onChange={(e) => void choose(e)}
          className="max-w-full rounded-sm text-[var(--text-sm)] text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]"
        />
        <div aria-live="polite" className="text-[var(--text-sm)] text-[var(--fg)]">
          {busy && <p>Checking…</p>}
          {result && (
            <VStack gap="sm">
              <p className="break-words">
                {result.checked === 0
                  ? `No object was fully checked and ${result.problems === 0 ? "no problem was" : `${result.problems} ${result.problems === 1 ? "problem was" : "problems were"}`} reported from what could be read.`
                  : `${result.checked} ${result.checked === 1 ? "object was" : "objects were"} checked and ${result.problems === 0 ? "no problem was" : `${result.problems} ${result.problems === 1 ? "problem was" : "problems were"}`} found.`}
              </p>
              {result.notChecked.length > 0 && (
                <details open className="rounded-[var(--radius-panel)] border border-[var(--border-subtle)] bg-[var(--surface-base)] p-2.5">
                  <summary className="cursor-pointer text-[var(--text-xs)] font-medium text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]">
                    <span className="inline-flex flex-wrap items-center gap-2">
                      <Badge intent="warning" size="xs">Not checked</Badge>
                      <span>{result.notChecked.length} {result.notChecked.length === 1 ? "object was" : "objects were"} not checked</span>
                    </span>
                  </summary>
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-[var(--text-xs)] text-[var(--fg-muted)]">
                    {result.notChecked.map((n, i) => (
                      <li key={i} className="break-words">
                        <span className="font-medium text-[var(--fg)]">{[n.kind, n.name].filter(Boolean).join(" ") || "An object"}</span>
                        {": "}
                        {n.reason}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {result.findings.length > 0 && (
                <VStack gap="xs">
                  <h3 className="text-[var(--text-xs)] font-medium text-[var(--fg-muted)]">Findings from this file</h3>
                  <DataTable caption="Findings from this file" rows={result.findings} columns={AUDIT_COLUMNS} getRowKey={(f) => f.key} />
                </VStack>
              )}
            </VStack>
          )}
        </div>
        {error && <p role="alert" className="break-words text-[var(--text-sm)] text-[var(--status-danger)]">{error}</p>}
      </VStack>
    </Card>
  );
}
