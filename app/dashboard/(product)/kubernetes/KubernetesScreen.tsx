"use client";

import * as React from "react";
import { Card, DataTable, EmptyState, Section, VStack } from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { KUBERNETES_PATH, MANIFEST_MAX_BYTES, checkWorkloadFile, emptyText, fetchKubernetes, type FileCheck, type Kubernetes, type KubernetesFinding } from "@/lib/api/cloud-views";
import { customRoleAllows } from "@/lib/custom-roles";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";
import { SeverityText } from "../findings/FindingState";
import { CloudView, CoverageNote } from "../_cloud/CloudView";

export function KubernetesScreen() {
  const { role, customRole } = useSession();
  // The roles the Go API gives its operator tier; a custom role needs the route itself.
  const mayCheck = canDo(role, "runVerification") && (!customRole || customRoleAllows(role ?? "", customRole, "POST", "/api/k8s/audit"));
  return (
    <CloudView title="Kubernetes security" description="Failed checks on your Amazon EKS clusters and on workload files you check here." path={KUBERNETES_PATH} fetcher={fetchKubernetes}>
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
        </VStack>
      ),
    },
    { id: "severity", header: "Severity", mobile: "status", cell: (f) => (f.severity === "unknown" ? "Unknown" : <SeverityText severity={f.severity} />) },
    { id: "resource", header: where === "eks" ? "Cluster" : "Workload", mobile: "supporting", cell: (f) => <span className="break-all">{f.resource}</span> },
    where === "eks"
      ? { id: "account", header: "Account", mobile: "supporting", cell: (f) => f.accountRef || "Not recorded" }
      : { id: "namespace", header: "Namespace", mobile: "supporting", cell: (f) => f.namespace || "Not given" },
  ];
}

function Lists({ data, reload, mayCheck }: { data: Kubernetes; reload: () => void; mayCheck: boolean }) {
  const eks = data.findings.filter((f) => f.source === "eks");
  const file = data.findings.filter((f) => f.source === "file");
  const empty = emptyText(data, "EKS problems", "EKS clusters");
  return (
    <>
      <CoverageNote c={data} checked="EKS settings">
        {data.clusters > 0 ? `${data.clusters} EKS ${data.clusters === 1 ? "resource is" : "resources are"} in your inventory. ` : "No EKS cluster is in your inventory. "}
        A cloud scan checks the settings of a cluster, not the workloads that run in it.
      </CoverageNote>
      <Section title="EKS clusters" description="From the scans of your connected accounts.">
        {eks.length === 0 ? <EmptyState variant="bordered" title={empty.title} description={empty.description} />
          : <DataTable caption="EKS problems" rows={eks} columns={columns("eks")} getRowKey={(f) => f.key} />}
      </Section>
      <Section title="Workload files" description="The last result for every workload that was checked from a file. Checking a workload again replaces its result.">
        <VStack gap="md">
          {mayCheck && <FileForm onChecked={reload} />}
          {file.length === 0 ? (
            <EmptyState variant="bordered" title="No problems from workload files" description="Either no file was checked yet or the checked workloads passed. Workloads that were never checked are not known." />
          ) : (
            <DataTable caption="Problems in workload files" rows={file} columns={columns("file")} getRowKey={(f) => f.key} />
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
      setError("This file is larger than 1 MB. Export one namespace at a time.");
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
        <label htmlFor="workload-file" className="text-[var(--text-sm)] font-medium text-[var(--fg)]">Check a workload file</label>
        <p id="workload-file-help" className="break-words text-[var(--text-xs)] text-[var(--fg-muted)]">
          Export your workloads with <code className="break-all">kubectl get deploy,ds,sts,job,cronjob,pod -n example -o json</code> and choose the file (up to 1 MB). It is sent to
          Tricognita to be checked; the problems found are saved, the file is not. Remove secrets from it first.
        </p>
        <input id="workload-file" type="file" accept=".json,application/json" aria-describedby="workload-file-help" disabled={busy} onChange={(e) => void choose(e)}
          className="max-w-full text-[var(--text-sm)] text-[var(--fg)]" />
        <div aria-live="polite" className="text-[var(--text-sm)] text-[var(--fg)]">
          {busy && <p>Checking…</p>}
          {result && (
            <>
              <p>{result.checked} {result.checked === 1 ? "workload was" : "workloads were"} checked and {result.problems === 0 ? "no problem was" : `${result.problems} ${result.problems === 1 ? "problem was" : "problems were"}`} found.</p>
              {result.notChecked.length > 0 && (
                <details>
                  <summary className="cursor-pointer">{result.notChecked.length} {result.notChecked.length === 1 ? "object was" : "objects were"} not checked</summary>
                  <ul className="list-disc pl-5 text-[var(--text-xs)] text-[var(--fg-muted)]">
                    {result.notChecked.map((n, i) => <li key={i} className="break-words">{[n.kind, n.name].filter(Boolean).join(" ") || "An object"}: {n.reason}</li>)}
                  </ul>
                </details>
              )}
            </>
          )}
        </div>
        {error && <p role="alert" className="break-words text-[var(--text-sm)] text-[var(--rose-400)]">{error}</p>}
      </VStack>
    </Card>
  );
}
