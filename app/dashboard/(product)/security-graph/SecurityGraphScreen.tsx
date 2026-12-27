"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Button, FilterBar, FilterChip, VStack } from "@/lib/ui";
import { NODE_KIND_LABEL, fetchNeighbourhood, fetchSecurityGraph, graphPath, nodePath } from "@/lib/api/security-graph";
import { CloudPage, Loaded } from "@/lib/product/GraphShared";
import { GraphNodeView, SecurityGraphView } from "@/lib/product/SecurityGraphView";

const INPUT = "rounded-[var(--radius-tight)] border border-[var(--border)] bg-transparent px-2 py-1 text-[var(--text-xs)]";

export function SecurityGraphScreen() {
  const params = useSearchParams();
  const node = params.get("node") ?? "";
  return (
    <CloudPage title="Security graph" description="How identities, workloads, networks and data in your AWS accounts relate. Each relationship shows where it comes from.">
      {node ? <NodePart key={node} node={node} /> : <SearchPart q={params.get("q") ?? ""} kind={params.get("kind") ?? ""} />}
    </CloudPage>
  );
}

function SearchPart({ q, kind }: { q: string; kind: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const go = (nextQ: string, nextKind: string) => {
    const p = new URLSearchParams();
    if (nextQ) p.set("q", nextQ);
    if (nextKind) p.set("kind", nextKind);
    router.replace(p.size ? `${pathname}?${p}` : pathname, { scroll: false });
  };
  return (
    <VStack gap="lg">
      <form
        key={q}
        role="search"
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          go(String(new FormData(e.currentTarget).get("q") ?? "").trim(), kind);
        }}
      >
        <input name="q" type="search" aria-label="Search by name" placeholder="Search by name" defaultValue={q} maxLength={100} className={INPUT} />
        <select aria-label="Type" value={kind} onChange={(e) => go(q, e.target.value)} className={INPUT}>
          <option value="">All types</option>
          {Object.entries(NODE_KIND_LABEL).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
        <Button type="submit" variant="secondary" size="sm">Search</Button>
      </form>
      <Loaded path={graphPath(q, kind)} fetcher={fetchSecurityGraph} what="the security graph">
        {(data) => <SecurityGraphView data={data} filtered={Boolean(q || kind)} />}
      </Loaded>
    </VStack>
  );
}

function NodePart({ node }: { node: string }) {
  const [depth, setDepth] = React.useState(1);
  return (
    <VStack gap="lg">
      <Link className="text-[var(--text-xs)] underline" href="/dashboard/security-graph">Back to search</Link>
      <FilterBar label="Steps to follow">
        {[1, 2, 3].map((d) => <FilterChip key={d} active={depth === d} onClick={() => setDepth(d)}>{d}</FilterChip>)}
      </FilterBar>
      <Loaded path={nodePath(node, depth)} fetcher={fetchNeighbourhood} what="this part of the security graph" missing="This is not in the graph">
        {(data) => <GraphNodeView data={data} />}
      </Loaded>
    </VStack>
  );
}
