"use client";

import useSWR from "swr";
import { AuthorizingState, Badge, Button, DataTable, DateTime, EmptyState, ErrorState, NotAuthorizedState, PageHeader, Section, Skeleton, VStack } from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { roleMayCallApi } from "@/lib/api-authz";
import { isDeniedError } from "@/lib/api/client";
import {
  AREA_LABEL, DRIFT_LABEL, fetchCodeDrift, fetchCodeScan, kindLabel, resultText, SCAN_ID, type CodeFile, type CodeFinding, type DriftRow,
} from "@/lib/api/code-scans";
import { NotImplementedError } from "@/lib/data/types";
import { useSession } from "@/lib/use-session";
import { SeverityText } from "../../findings/FindingState";
import { CodeStatus } from "../CodeSecurityScreen";

const CRUMBS = [{ label: "Code security", href: "/dashboard/code-security" }, { label: "Scan" }];
const MUTED = "text-[var(--text-xs)] text-[var(--fg-muted)]";
const once = { revalidateOnFocus: false, shouldRetryOnError: false };

export function CodeScanScreen({ scanId }: { scanId: string }) {
  const { role, isLoading } = useSession();
  if (isLoading) return <AuthorizingState />;
  if (!roleMayCallApi(role, "/api/code/scans", "GET")) {
    return (
      <VStack gap="lg">
        <PageHeader title="Code scan" breadcrumbs={CRUMBS} />
        <NotAuthorizedState subject="code scans" askWho="an administrator" />
      </VStack>
    );
  }
  return <CodeScanDetail scanId={scanId} />;
}

const where = (f: CodeFinding) => (f.line ? `${f.path}:${f.line}` : f.path);

const findingColumns: Column<CodeFinding>[] = [
  {
    id: "title",
    header: "Problem",
    mobile: "title",
    cell: (f) => (
      <VStack gap="xs" className="min-w-0">
        <span className="break-words text-[var(--text-sm)] font-medium text-[var(--fg)]">{f.title}</span>
        {f.detail && <span className={`break-words ${MUTED}`}>{f.detail}</span>}
        {f.remediation && <span className="break-words text-[var(--text-xs)] text-[var(--fg)]">{f.remediation}</span>}
      </VStack>
    ),
  },
  { id: "severity", header: "Severity", mobile: "status", width: "w-[100px]", cell: (f) => <SeverityText severity={f.severity} /> },
  {
    id: "where",
    header: "Where",
    mobile: "supporting",
    cell: (f) => (
      <VStack gap="xs" className="min-w-0">
        <span className="break-all text-[var(--text-xs)]">{where(f)}</span>
        {f.resource_name && <span className={`break-all ${MUTED}`}>{f.resource_name}</span>}
      </VStack>
    ),
  },
  {
    id: "rule",
    header: "Rule",
    mobile: "supporting",
    cell: (f) => (
      <VStack gap="xs">
        <span className="text-[var(--text-xs)]">{f.rule_id}</span>
        <span className={MUTED}>{f.control_id ? `${AREA_LABEL[f.area]} · ${f.control_id}` : AREA_LABEL[f.area]}</span>
      </VStack>
    ),
  },
];

const fileColumns: Column<CodeFile>[] = [
  {
    id: "path",
    header: "File",
    mobile: "title",
    cell: (f) => (
      <VStack gap="xs" className="min-w-0">
        <span className="break-all text-[var(--text-xs)] text-[var(--fg)]">{f.path}</span>
        {f.reason && <span className={`break-words ${MUTED}`}>{f.reason}</span>}
      </VStack>
    ),
  },
  { id: "kind", header: "Kind", mobile: "supporting", cell: (f) => <span className="text-[var(--text-xs)]">{kindLabel(f.kind)}</span> },
  {
    id: "status",
    header: "Status",
    mobile: "status",
    cell: (f) => <Badge size="xs" intent={f.status === "ASSESSED" ? "info" : "warning"}>{f.status === "ASSESSED" ? "Read" : "Not assessed"}</Badge>,
  },
];

function CodeScanDetail({ scanId }: { scanId: string }) {
  const valid = SCAN_ID.test(scanId);
  const { data: scan, error, isLoading, mutate } = useSWR(valid ? ["code-scan", scanId] : null, () => fetchCodeScan(scanId), once);

  if (isLoading) {
    return (
      <VStack gap="sm" aria-busy="true" aria-label="Loading the code scan">
        {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
      </VStack>
    );
  }
  if (!scan) {
    const missing = !valid || error instanceof NotImplementedError;
    return (
      <VStack gap="lg">
        <PageHeader title="Code scan" breadcrumbs={CRUMBS} />
        {missing ? (
          <EmptyState variant="bordered" title="This scan was not found" description="It does not exist, or it belongs to another organisation." />
        ) : isDeniedError(error) ? (
          <ErrorState title="You do not have access to code scans" description="Your account is not allowed to see this. Ask an administrator if you need it." />
        ) : (
          <ErrorState
            title="We could not load this scan"
            description="The request did not complete, so its result is not known here."
            detail={error instanceof Error ? error.message : undefined}
            action={<Button variant="secondary" size="sm" onClick={() => void mutate()}>Try again</Button>}
          />
        )}
      </VStack>
    );
  }

  const failed = (scan.findings ?? []).filter((f) => f.status === "FAIL");
  const unknown = (scan.findings ?? []).filter((f) => f.status === "UNKNOWN");
  const key = (f: CodeFinding) => [f.rule_id, f.path, f.line, f.resource_name, f.detail, f.fingerprint].join("|");
  return (
    <VStack gap="lg">
      <PageHeader
        title={scan.name}
        breadcrumbs={CRUMBS}
        description={resultText(scan)}
        meta={<><DateTime value={scan.created_at} variant="both" /> · {scan.created_by}{scan.repository ? ` · ${scan.repository}` : ""}</>}
        actions={<CodeStatus scan={scan} />}
      />
      {scan.truncated && <p role="note" className="text-[var(--text-xs)] text-[var(--fg)]">There was more than one scan keeps, so this list is not complete.</p>}
      {scan.existing > 0 && <p className={MUTED}>{scan.existing} more were there before this change and are not listed.</p>}

      <Section title="Problems" spacing="sm">
        <DataTable
          caption="Problems found"
          rows={failed}
          columns={findingColumns}
          getRowKey={key}
          empty={
            <EmptyState
              variant="bordered"
              title={scan.status === "complete" ? "No problems found" : scan.status === "partial" ? "No problems found in what was read" : "Not assessed"}
              description={scan.status === "complete" ? "Every submitted file was read. Only what our rules cover was checked." : "Some or all files could not be read. See Files below."}
            />
          }
        />
      </Section>

      {unknown.length > 0 && (
        <Section title="Unknown" spacing="sm">
          <p className={MUTED}>The value is only set when you deploy, so these are neither safe nor unsafe.</p>
          <DataTable caption="Settings with an unknown value" rows={unknown} columns={findingColumns} getRowKey={key} />
        </Section>
      )}

      <Drift scanId={scanId} />

      <Section title="Files" spacing="sm">
        {scan.resources_unsupported > 0 && (
          <p className={`break-words ${MUTED}`}>
            {scan.resources_scanned} resources were checked. {scan.resources_unsupported} have a type our rules do not cover, so nothing is known about
            them: {scan.unsupported_resource_types.join(", ")}.
          </p>
        )}
        <DataTable caption="Files" rows={scan.files ?? []} columns={fileColumns} getRowKey={(f) => f.path} />
      </Section>
    </VStack>
  );
}

const verdict = (v: string) => (v === "PASS" ? "Safe" : v === "FAIL" ? "Not safe" : "Not known");

const driftColumns: Column<DriftRow>[] = [
  {
    id: "resource",
    header: "Resource",
    mobile: "title",
    cell: (r) => (
      <VStack gap="xs" className="min-w-0">
        <span className="break-all text-[var(--text-sm)] font-medium text-[var(--fg)]">{r.address}</span>
        {r.reason && <span className={`break-words ${MUTED}`}>{r.reason}</span>}
      </VStack>
    ),
  },
  {
    id: "result",
    header: "Result",
    mobile: "status",
    cell: (r) => (
      <Badge size="xs" intent={r.result === "same" ? "success" : r.result === "not_assessed" ? "neutral" : "warning"}>{DRIFT_LABEL[r.result] ?? "Not assessed"}</Badge>
    ),
  },
  { id: "check", header: "Check", mobile: "supporting", cell: (r) => <span className="break-all text-[var(--text-xs)]">{r.check_id}</span> },
  { id: "code", header: "In the code", mobile: "supporting", cell: (r) => verdict(r.code) },
  { id: "cloud", header: "In the account", mobile: "supporting", cell: (r) => verdict(r.cloud) },
  { id: "seen", header: "Account scanned", mobile: "supporting", cell: (r) => (r.scanned_at ? <DateTime value={r.scanned_at} variant="relative" /> : "Not scanned") },
];

function Drift({ scanId }: { scanId: string }) {
  const { data, error, isLoading, mutate } = useSWR(["code-drift", scanId], () => fetchCodeDrift(scanId), once);
  return (
    <Section title="Compared with your account" spacing="sm">
      {isLoading ? (
        <Skeleton className="h-12 w-full" />
      ) : !data ? (
        <ErrorState
          title="The comparison could not be loaded"
          description="It is not known whether your account differs from the code."
          detail={error instanceof Error ? error.message : undefined}
          action={<Button variant="secondary" size="sm" onClick={() => void mutate()}>Try again</Button>}
        />
      ) : data.rows.length === 0 ? (
        <EmptyState variant="bordered" title="Not assessed" description={data.reason ?? "There is nothing to compare."} />
      ) : (
        <VStack gap="sm">
          <p className={MUTED}>
            {data.reason ?? `${data.counts.changed} different, ${data.counts.missing} not in the account, ${data.counts.same} the same, ${data.counts.not_assessed} not assessed.`}{" "}
            Only settings that both our code rules and our account checks cover are compared, with the last full scan of each account.
          </p>
          <DataTable caption="Code compared with the account" rows={data.rows} columns={driftColumns} getRowKey={(r) => `${r.address}|${r.resource_uid}|${r.check_id}`} />
        </VStack>
      )}
    </Section>
  );
}
