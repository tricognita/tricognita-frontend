"use client";

import * as React from "react";
import { Card, EmptyState, FilterBar, FilterChip, Section, VStack } from "@/lib/ui";
import { emptyText, kindLabel, type AttackPath, type AttackPaths } from "@/lib/api/security-graph";
import { EdgeLine, GraphCoverageNotes, ScoreReasons, StateBadge } from "./GraphShared";

const NONE = { title: "No attack paths found", description: "In what was read, nothing leads from outside or from a weakly protected user to full control or to a data store." };

export function AttackPathsView({ data }: { data: AttackPaths }) {
  const [confirmedOnly, setConfirmedOnly] = React.useState(false);
  const paths = confirmedOnly ? data.paths.filter((p) => p.state === "confirmed") : data.paths;
  const none = emptyText(data.accounts, NONE);
  const empty =
    data.truncated && none === NONE
      ? { title: `${NONE.title} so far`, description: "This does not mean there are none: the search stopped at its limit before everything was checked." }
      : none;
  return (
    <VStack gap="lg">
      <GraphCoverageNotes accounts={data.accounts} />
      {data.chokePoints.length > 0 && (
        <Section title="Fix these first" description="Removing one of these relationships closes the most paths. Each was checked by searching again without it." spacing="sm">
          <ol className="space-y-3">
            {data.chokePoints.map((c) => (
              <li key={`${c.edge.from}|${c.edge.kind}|${c.edge.to}`}>
                <Card density="compact">
                  <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">Closes {c.closes} of {data.total} {data.total === 1 ? "path" : "paths"}</p>
                  <EdgeLine edge={c.edge} nodes={data.nodes} />
                </Card>
              </li>
            ))}
          </ol>
        </Section>
      )}
      <Section title="Paths" description={`Ways of up to ${data.maxSteps} steps to full control of an account or to a data store. A path shows what the settings allow; it does not say that anyone has used it.`} spacing="sm">
        {data.paths.length === 0 ? (
          <EmptyState variant="bordered" title={empty.title} description={empty.description} />
        ) : (
          <VStack gap="sm">
            <FilterBar label="Show">
              <FilterChip active={!confirmedOnly} onClick={() => setConfirmedOnly(false)}>All</FilterChip>
              <FilterChip active={confirmedOnly} onClick={() => setConfirmedOnly(true)}>Confirmed only</FilterChip>
            </FilterBar>
            <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
              Showing {paths.length} of {data.total}.{data.truncated && " There is more than this page lists; the highest scores come first."}
            </p>
            <ul aria-label="Attack paths" className="space-y-3">
              {paths.map((p) => <li key={p.id}><PathCard path={p} data={data} /></li>)}
            </ul>
          </VStack>
        )}
      </Section>
    </VStack>
  );
}

function PathCard({ path, data }: { path: AttackPath; data: AttackPaths }) {
  const entry = data.nodes.get(path.entry);
  const target = data.nodes.get(path.target);
  return (
    <Card density="compact">
      <VStack gap="sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="min-w-0 break-words text-[var(--text-sm)] font-medium text-[var(--fg)]">
            {entry?.name} to {target?.name}
            <span className="font-normal text-[var(--fg-muted)]"> · {target && kindLabel(target.kind)}</span>
          </h3>
          <span className="flex items-center gap-2 text-[var(--text-xs)] text-[var(--fg)]">
            Score {path.score} of 100 <StateBadge state={path.state} />
          </span>
        </div>
        <details>
          <summary className="cursor-pointer text-[var(--text-xs)] text-[var(--fg)]">
            {path.steps.length} {path.steps.length === 1 ? "step" : "steps"} and why it has this score
          </summary>
          <VStack gap="sm" className="mt-2">
            <ol aria-label="Steps" className="list-decimal space-y-2 pl-5">
              {path.steps.map((s) => <li key={`${s.from}|${s.kind}|${s.to}`}><EdgeLine edge={s} nodes={data.nodes} /></li>)}
            </ol>
            <ScoreReasons reasons={path.reasons} label="Why this score" />
          </VStack>
        </details>
      </VStack>
    </Card>
  );
}
