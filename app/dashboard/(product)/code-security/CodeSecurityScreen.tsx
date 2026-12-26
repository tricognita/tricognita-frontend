"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import {
  AuthorizingState, Badge, Button, Card, CardBody, DataTable, DateTime, EmptyState, ErrorState, NotAuthorizedState, PageHeader, VStack,
} from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { roleMayCallApi } from "@/lib/api-authz";
import { isDeniedError } from "@/lib/api/client";
import { fetchCodeScans, resultText, SOURCE_LABEL, submitCode, type CodeScan } from "@/lib/api/code-scans";
import { useSession } from "@/lib/use-session";
import { CodeTabs } from "./CodeTabs";

const DESCRIPTION = "Check infrastructure code, GitHub Actions workflows and secrets in your files before you deploy them.";

export function CodeSecurityScreen() {
  const { role, isLoading } = useSession();
  if (isLoading) return <AuthorizingState />;
  if (!roleMayCallApi(role, "/api/code/scans", "GET")) {
    return (
      <VStack gap="lg">
        <PageHeader title="Code security" description={DESCRIPTION} />
        <NotAuthorizedState subject="code scans" askWho="an administrator" />
      </VStack>
    );
  }
  return <CodeScans mayScan={roleMayCallApi(role, "/api/code/scans", "POST")} />;
}

export function CodeStatus({ scan }: { scan: Pick<CodeScan, "status" | "failed"> }) {
  if (scan.status === "not_assessed") return <Badge size="xs" intent="neutral">Not assessed</Badge>;
  if (scan.failed > 0) return <Badge size="xs" intent="danger">Problems found</Badge>;
  if (scan.status === "partial") return <Badge size="xs" intent="warning">Partly assessed</Badge>;
  return <Badge size="xs" intent="success">No problems found</Badge>;
}

const columns: Column<CodeScan>[] = [
  {
    id: "name",
    header: "Submitted",
    mobile: "title",
    cell: (s) => (
      <VStack gap="xs" className="min-w-0">
        <span className="break-all text-[var(--text-sm)] font-medium text-[var(--fg)]">{s.name}</span>
        <span className="break-all text-[var(--text-xs)] text-[var(--fg-muted)]">
          {SOURCE_LABEL[s.source] ?? s.source} by {s.created_by}
        </span>
      </VStack>
    ),
  },
  { id: "status", header: "Status", mobile: "status", cell: (s) => <CodeStatus scan={s} /> },
  { id: "result", header: "Result", mobile: "supporting", cell: (s) => <span className="text-[var(--text-xs)]">{resultText(s)}</span> },
  { id: "when", header: "When", mobile: "supporting", cell: (s) => <DateTime value={s.created_at} variant="relative" /> },
];

function CodeScans({ mayScan }: { mayScan: boolean }) {
  const list = useSWR("code-scans", fetchCodeScans, { revalidateOnFocus: false, shouldRetryOnError: false });
  return (
    <VStack gap="lg">
      <PageHeader
        title="Code security"
        description={DESCRIPTION}
        actions={list.data ? <Button variant="ghost" size="sm" onClick={() => void list.mutate()}>Refresh</Button> : undefined}
      />
      <CodeTabs active="scans" />
      {mayScan ? (
        <SubmitPanel />
      ) : (
        <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">Your role can read results. Ask an administrator or a security operator to scan files.</p>
      )}
      {list.isLoading ? (
        <DataTable caption="Code scans" rows={[]} columns={columns} getRowKey={(s) => s.id} loading />
      ) : isDeniedError(list.error) ? (
        <ErrorState title="You do not have access to code scans" description="Your account is not allowed to see this. Ask an administrator if you need it." />
      ) : !list.data ? (
        <ErrorState
          title="We could not load your code scans"
          description="The request did not complete, so this is not an empty list."
          detail={list.error instanceof Error ? list.error.message : undefined}
          action={<Button variant="secondary" size="sm" onClick={() => void list.mutate()}>Try again</Button>}
        />
      ) : (
        <>
          <DataTable
            caption="Code scans"
            rows={list.data.scans}
            columns={columns}
            getRowKey={(s) => s.id}
            rowHref={(s) => `/dashboard/code-security/${s.id}`}
            empty={<EmptyState variant="bordered" title="No code scanned yet" description="Nothing has been checked, so nothing is known about your code." />}
          />
          {list.data.more && <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">Only the newest {list.data.scans.length} scans are listed.</p>}
          {list.error && <p role="alert" className="text-[var(--text-xs)] text-[var(--fg)]">The list could not be updated, so it may be out of date.</p>}
        </>
      )}
    </VStack>
  );
}

function SubmitPanel() {
  const router = useRouter();
  const input = React.useRef<HTMLInputElement>(null);
  const [file, setFile] = React.useState<File | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!file || busy) return;
    setBusy(true);
    setError(null);
    try {
      const scan = await submitCode(file);
      router.push(`/dashboard/code-security/${scan.id}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardBody>
        <form onSubmit={submit} aria-busy={busy}>
          <VStack gap="sm">
            <label htmlFor="code-file" className="text-[var(--text-sm)] font-medium text-[var(--fg)]">Scan a file or a zip file</label>
            <p id="code-file-help" className="text-[var(--text-xs)] text-[var(--fg-muted)]">
              A Terraform plan or state in JSON, a CloudFormation or CDK template, a GitHub Actions workflow, any text file, git history saved with
              <code>git log -p &gt; history.patch</code>, or a zip file of a
              repository, up to 1 MB. For Terraform, run <code>terraform show -json plan.out</code>: .tf files are only checked for secrets. Your
              files are read once and not kept, and secret values are never stored.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={input}
                id="code-file"
                type="file"
                aria-describedby="code-file-help"
                disabled={busy}
                onChange={(e) => {
                  setFile(e.target.files?.[0] ?? null);
                  setError(null);
                }}
                className="max-w-full text-[var(--text-xs)] text-[var(--fg)]"
              />
              <Button type="submit" size="sm" disabled={!file || busy}>{busy ? "Scanning…" : "Scan"}</Button>
            </div>
            {error && <p role="alert" className="break-words text-[var(--text-xs)] text-[var(--fg)]">{error}</p>}
          </VStack>
        </form>
      </CardBody>
    </Card>
  );
}
