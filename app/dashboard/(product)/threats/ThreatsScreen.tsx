"use client";

import { DataTable, DateTime, EmptyState, Section, VStack } from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { TACTIC_LABEL, THREATS_PATH, emptyText, fetchThreats, type Threat, type Threats } from "@/lib/api/cloud-views";
import { SeverityText } from "../findings/FindingState";
import { CloudView, CoverageNote } from "../_cloud/CloudView";

export function ThreatsScreen() {
  return (
    <CloudView title="Threats" description="Signs of an attack in your connected AWS accounts, and the detection that is missing." path={THREATS_PATH} fetcher={fetchThreats}>
      {(data) => <Lists data={data} />}
    </CloudView>
  );
}

const title: Column<Threat> = {
  id: "title", header: "What", mobile: "title",
  cell: (t) => (
    <VStack gap="xs" className="min-w-0">
      <span className="break-words text-[var(--text-sm)] font-medium text-[var(--fg)]">{t.title}</span>
      {t.advice && <span className="break-words text-[var(--text-xs)] text-[var(--fg-muted)]">Suggested: {t.advice}</span>}
    </VStack>
  ),
};
const rest: Column<Threat>[] = [
  { id: "severity", header: "Severity", mobile: "status", cell: (t) => (t.severity === "unknown" ? "Unknown" : <SeverityText severity={t.severity} />) },
  { id: "resource", header: "Where", mobile: "supporting", cell: (t) => <span className="break-all">{t.resource || "Not recorded"}</span> },
  { id: "account", header: "Account", mobile: "supporting", cell: (t) => t.accountRef || "Not recorded" },
  { id: "seen", header: "Seen", mobile: "supporting", cell: (t) => (t.observedAt ? <DateTime value={t.observedAt} variant="relative" /> : "Not recorded") },
];
const kind: Column<Threat> = { id: "kind", header: "Kind", mobile: "supporting", cell: (t) => TACTIC_LABEL[t.tactic] ?? t.tactic };

function Lists({ data }: { data: Threats }) {
  const none = emptyText(data, "missing detection", "threat detection");
  return (
    <>
      <CoverageNote c={data} checked="Detection settings">
        This comes from scans and from events your systems send to Tricognita. There is no live monitoring here, so an attack can be under way without being listed.
      </CoverageNote>
      <Section title="Signs of an attack" description="Results of your detection services, and events that were sent to Tricognita.">
        {data.threats.length === 0 ? (
          <EmptyState variant="bordered" title="No signs of an attack were reported" description="This is not proof that there is none: only scan results and events that were sent here are looked at." />
        ) : (
          <DataTable caption="Signs of an attack" rows={data.threats} columns={[title, rest[0], kind, ...rest.slice(1)]} getRowKey={(t) => t.key} />
        )}
      </Section>
      <Section title="Detection that is missing" description="A log or detector is off or incomplete. Nothing was detected here, but an attack could go unseen.">
        {data.safeguards.length === 0 ? (
          <EmptyState variant="bordered" title={none.title} description={none.description} />
        ) : (
          <DataTable caption="Detection that is missing" rows={data.safeguards} columns={[title, ...rest]} getRowKey={(t) => t.key} />
        )}
      </Section>
    </>
  );
}
