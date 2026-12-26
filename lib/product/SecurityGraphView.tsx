"use client";

import * as React from "react";
import Link from "next/link";
import { Card, DataTable, EmptyState, Section, VStack } from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { SENSITIVITY_LABEL, edgeText, emptyText, kindLabel, type GraphEdge, type GraphNeighbourhood, type GraphNode, type SecurityGraph } from "@/lib/api/security-graph";
import { EdgeLine, GraphCoverageNotes, NodeLink, StateBadge } from "./GraphShared";

const sensitivity = (n: GraphNode): string =>
  n.sensitivity ? `${SENSITIVITY_LABEL[n.sensitivity] ?? n.sensitivity}${n.classification ? ` (${n.classification})` : ""}` : "";

export function SecurityGraphView({ data, filtered }: { data: SecurityGraph; filtered: boolean }) {
  const empty = filtered
    ? { title: "Nothing matches", description: "No resource or identity that was read matches this search." }
    : emptyText(data.accounts, { title: "Nothing found", description: "The accounts were read and hold none of the resources this page shows." });
  const columns: Column<GraphNode>[] = [
    { id: "name", header: "Name", mobile: "title", cell: (n) => <NodeLink node={n} /> },
    { id: "kind", header: "Type", mobile: "supporting", cell: (n) => kindLabel(n.kind) },
    { id: "region", header: "Region", mobile: "supporting", cell: (n) => n.region || "Global" },
    { id: "data", header: "Data", mobile: "supporting", cell: (n) => sensitivity(n) || <span aria-label="Does not apply">–</span> },
  ];
  return (
    <VStack gap="lg">
      <GraphCoverageNotes accounts={data.accounts} />
      {data.nodes.length === 0 ? (
        <EmptyState variant="bordered" title={empty.title} description={empty.description} />
      ) : (
        <VStack gap="sm">
          <DataTable caption="Resources and identities" rows={data.nodes} columns={columns} getRowKey={(n) => n.id} />
          {data.truncated && <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">Only the first {data.nodes.length} are listed. Search by name or choose a type to see others.</p>}
        </VStack>
      )}
    </VStack>
  );
}

const FACTS: Record<string, string> = {
  console: "Signs in with a password", mfa: "Has an MFA device", active_keys: "Active access keys", oldest_key_days: "Oldest key, in days", last_activity: "Last activity",
  state: "State", scheme: "Scheme", internet_route: "Has a route to the internet", type: "Policy type", service_linked: "Managed by an AWS service", external: "In another account",
};

/** One node in the middle, what leads to it on the left and what it leads to on the right; then every relationship with its evidence. */
export function GraphNodeView({ data }: { data: GraphNeighbourhood }) {
  const nodes = new Map(data.nodes.map((n) => [n.id, n]));
  const n = data.node;
  const incoming = data.edges.filter((e) => e.to === n.id);
  const outgoing = data.edges.filter((e) => e.from === n.id);
  const further = data.edges.filter((e) => e.to !== n.id && e.from !== n.id);
  const identity = ["user", "role", "root_user"].includes(n.kind) && n.attrs.external !== "yes";
  return (
    <VStack gap="lg">
      <div className="grid items-center gap-4 lg:grid-cols-[1fr_auto_1fr]">
        <Side title="Leads here" edges={incoming} other={(e) => nodes.get(e.from)} arrow="to" />
        <Card className="text-center">
          <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">{kindLabel(n.kind)}{n.region && ` · ${n.region}`}</p>
          <h2 className="break-all text-[var(--text-lg)] font-medium text-[var(--fg)]">{n.name}</h2>
          {n.sensitivity && <p className="text-[var(--text-xs)] text-[var(--fg)]">{sensitivity(n)}</p>}
          <dl className="mt-2 text-[var(--text-xs)] text-[var(--fg-muted)]">
            {Object.entries(n.attrs).map(([k, v]) => (
              <div key={k} className="flex justify-center gap-1"><dt>{FACTS[k] ?? k.replaceAll("_", " ")}:</dt><dd className="text-[var(--fg)]">{v.replaceAll("_", " ")}</dd></div>
            ))}
          </dl>
          {identity && <Link className="mt-2 inline-block text-[var(--text-xs)] underline" href={`/dashboard/identity-risk?identity=${n.id}`}>Risk and permissions</Link>}
        </Card>
        <Side title="Leads to" edges={outgoing} other={(e) => nodes.get(e.to)} arrow="from" />
      </div>
      <Section title="Evidence" description="Every relationship, why it is there and which AWS read it comes from." spacing="sm">
        {data.edges.length === 0 ? (
          <EmptyState variant="bordered" title="No relationships found" description="Nothing that was read links this to anything else. What was not read is listed below." />
        ) : (
          <VStack gap="sm">
            <ul aria-label="Direct relationships" className="space-y-3">
              {[...incoming, ...outgoing].map((e) => <li key={`${e.from}|${e.kind}|${e.to}`}><EdgeLine edge={e} nodes={nodes} /></li>)}
            </ul>
            {further.length > 0 && (
              <details>
                <summary className="cursor-pointer text-[var(--text-sm)] text-[var(--fg)]">{further.length} further away</summary>
                <ul className="mt-2 space-y-3">
                  {further.map((e) => <li key={`${e.from}|${e.kind}|${e.to}`}><EdgeLine edge={e} nodes={nodes} /></li>)}
                </ul>
              </details>
            )}
            {data.truncated && <p className="text-[var(--text-xs)] text-[var(--fg)]">There are more relationships than this page lists. The nearest come first.</p>}
          </VStack>
        )}
      </Section>
      <GraphCoverageNotes accounts={data.accounts} />
    </VStack>
  );
}

const SIDE_LIMIT = 12;

function Side({ title, edges, other, arrow }: { title: string; edges: GraphEdge[]; other: (e: GraphEdge) => GraphNode | undefined; arrow: "to" | "from" }) {
  return (
    <section aria-label={title} className="min-w-0">
      <h3 className="mb-2 text-[var(--text-xs)] text-[var(--fg-muted)]">{title}</h3>
      {edges.length === 0 ? <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">Nothing that was read.</p> : (
        <ul className="space-y-2">
          {edges.slice(0, SIDE_LIMIT).map((e) => {
            const n = other(e);
            return n && (
              <li key={`${e.from}|${e.kind}|${e.to}`} className="rounded-[var(--radius-tight)] border border-[var(--border)] px-3 py-2 text-[var(--text-xs)] text-[var(--fg-muted)]">
                {arrow === "from" && <>{edgeText(e)} </>}
                <NodeLink node={n} /> <span>({kindLabel(n.kind)})</span>
                {arrow === "to" && <> {edgeText(e)} this</>}
                {e.state !== "confirmed" && <> <StateBadge state={e.state} /></>}
              </li>
            );
          })}
          {edges.length > SIDE_LIMIT && <li className="text-[var(--text-xs)] text-[var(--fg-muted)]">and {edges.length - SIDE_LIMIT} more, listed below</li>}
        </ul>
      )}
    </section>
  );
}
