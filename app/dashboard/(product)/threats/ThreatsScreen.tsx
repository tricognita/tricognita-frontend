"use client";

import * as React from "react";
import useSWR from "swr";
import { AuthorizingState, Button, DataTable, DateTime, EmptyState, ErrorState, NotAuthorizedState, PageHeader, Section, Skeleton, VStack } from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { isAbortError, isDeniedError } from "@/lib/api/client";
import { TACTIC_LABEL, THREATS_PATH, emptyText, fetchThreats, type Threat, type Threats } from "@/lib/api/cloud-views";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";
import { SeverityText } from "../findings/FindingState";
import { CloudLoading, CoverageNote } from "../_cloud/CloudView";
import { DetectionsSection } from "./DetectionsSection";
import { ThreatSettingsSection } from "./ThreatSettingsSection";

const DESCRIPTION = "Threat detections from CloudTrail and GuardDuty, event retention, and GuardDuty findings.";

export function ThreatsScreen() {
  const { role, mfaVerified, isLoading } = useSession();
  if (isLoading) return <AuthorizingState />;
  if (!canDo(role, "viewFindings")) {
    return (
      <VStack gap="lg">
        <PageHeader title="Threats" description={DESCRIPTION} />
        <NotAuthorizedState subject="threats" askWho="an administrator" />
      </VStack>
    );
  }
  return (
    <VStack gap="lg">
      <PageHeader title="Threats" description={DESCRIPTION} />
      <React.Suspense fallback={<Skeleton className="h-40 w-full" />}>
        <DetectionsSection />
      </React.Suspense>
      <ThreatSettingsSection isAdmin={role === "ADMIN"} mfaVerified={mfaVerified} />
      <GuardDutyFindingsSection />
    </VStack>
  );
}

const titleCol: Column<Threat> = {
  id: "title",
  header: "What",
  mobile: "title",
  cell: (t) => (
    <VStack gap="xs" className="min-w-0">
      <span className="break-words text-[var(--text-sm)] font-medium text-[var(--fg)]">{t.title}</span>
      {t.advice && <span className="break-words text-[var(--text-xs)] text-[var(--fg-muted)]">Suggested: {t.advice}</span>}
    </VStack>
  ),
};
const restCols: Column<Threat>[] = [
  { id: "severity", header: "Severity", mobile: "status", cell: (t) => (t.severity === "unknown" ? "Unknown" : <SeverityText severity={t.severity} />) },
  { id: "resource", header: "Where", mobile: "supporting", cell: (t) => <span className="break-all">{t.resource || "Not recorded"}</span> },
  { id: "account", header: "Account", mobile: "supporting", cell: (t) => t.accountRef || "Not recorded" },
  { id: "seen", header: "Seen", mobile: "supporting", cell: (t) => (t.observedAt ? <DateTime value={t.observedAt} variant="relative" /> : "Not recorded") },
];
const kindCol: Column<Threat> = { id: "kind", header: "Kind", mobile: "supporting", cell: (t) => TACTIC_LABEL[t.tactic] ?? t.tactic };

function GuardDutyFindingsSection() {
  const view = useSWR<Threats, Error>(THREATS_PATH, fetchThreats, { revalidateOnFocus: false, shouldRetryOnError: false });
  const reload = () => void view.mutate().catch(() => undefined);
  const error = view.error && !isAbortError(view.error) ? view.error : null;

  return (
    <Section
      title="GuardDuty findings"
      description="Signs of an attack in your connected AWS accounts, and the detection that is missing."
      actions={view.data !== undefined ? <Button variant="ghost" size="sm" onClick={reload}>Refresh</Button> : undefined}
    >
      {isDeniedError(error) ? (
        <ErrorState variant="denied" title="You do not have access to GuardDuty findings" description="Your account is not allowed to see this. Ask an administrator if you need it." />
      ) : view.data !== undefined ? (
        <VStack gap="md">
          {error && (
            <p role="alert" className="break-words text-[var(--text-xs)] text-[var(--status-danger)]">
              This could not be updated, so it may be out of date. {error.message}
            </p>
          )}
          <Lists data={view.data} />
        </VStack>
      ) : error ? (
        <ErrorState
          title="We could not load GuardDuty findings"
          description="The request did not complete, so this is not an all-clear. Nothing in your cloud changed."
          detail={error.message}
          action={<Button variant="secondary" size="sm" onClick={reload}>Try again</Button>}
        />
      ) : (
        <CloudLoading />
      )}
    </Section>
  );
}

function Lists({ data }: { data: Threats }) {
  const none = emptyText(data, "missing detection", "threat detection");
  return (
    <VStack gap="md">
      <CoverageNote c={data} checked="Detection settings">
        This comes from scans and from events your systems send to Tricognita. There is no live monitoring here, so an attack can be under way without being listed.
      </CoverageNote>
      <Section title="Signs of an attack" description="Results of your detection services, and events that were sent to Tricognita." spacing="sm">
        {data.threats.length === 0 ? (
          <EmptyState variant="bordered" title="No signs of an attack were reported" description="This is not proof that there is none: only scan results and events that were sent here are looked at." />
        ) : (
          <DataTable caption="Signs of an attack" rows={data.threats} columns={[titleCol, restCols[0], kindCol, ...restCols.slice(1)]} getRowKey={(t) => t.key} />
        )}
      </Section>
      <Section title="Detection that is missing" description="A log or detector is off or incomplete. Nothing was detected here, but an attack could go unseen." spacing="sm">
        {data.safeguards.length === 0 ? (
          <EmptyState variant="bordered" title={none.title} description={none.description} />
        ) : (
          <DataTable caption="Detection that is missing" rows={data.safeguards} columns={[titleCol, ...restCols]} getRowKey={(t) => t.key} />
        )}
      </Section>
    </VStack>
  );
}
