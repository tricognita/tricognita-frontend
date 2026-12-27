"use client";

import * as React from "react";
import Link from "next/link";
import useSWR from "swr";
import { AuthorizingState, Badge, Button, DateTime, EmptyState, ErrorState, NotAuthorizedState, PageHeader, Skeleton, VStack } from "@/lib/ui";
import { isAbortError, isDeniedError } from "@/lib/api/client";
import { edgeText, gapLines, type GraphAccount, type GraphEdge, type GraphNode, type ScoreReason } from "@/lib/api/security-graph";
import { NotImplementedError } from "@/lib/data/types";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";

/** A page only roles that may see cloud resources get; the API decides for real. */
export function CloudPage({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  const { role, isLoading } = useSession();
  if (isLoading) return <AuthorizingState />;
  return (
    <VStack gap="lg">
      <PageHeader title={title} description={description} />
      {canDo(role, "viewCloudResources") ? children : <NotAuthorizedState subject={title.toLowerCase()} askWho="an administrator" />}
    </VStack>
  );
}

/** Loads one answer and shows its loading, refused, failed and out-of-date states. */
export function Loaded<T>({ path, fetcher, what, missing, children }: { path: string; fetcher: (path: string) => Promise<T>; what: string; /** Shown for one item that is not there. */ missing?: string; children: (data: T) => React.ReactNode }) {
  const res = useSWR<T, Error>(path, fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  const failed = res.error && !isAbortError(res.error);
  if (isDeniedError(res.error)) {
    return <ErrorState title={`You do not have access to ${what}`} description="Your account is not allowed to see this. Ask an administrator if you need it." />;
  }
  if (missing && res.error instanceof NotImplementedError) {
    return <EmptyState variant="bordered" title={missing} description="It was not found in the latest scan of your connected accounts." />;
  }
  if (res.data === undefined) {
    return failed ? (
      <ErrorState
        title={`We could not load ${what}`}
        description="The request did not complete, so this is not an all-clear. Nothing in your cloud changed."
        detail={res.error?.message}
        action={<Button variant="secondary" size="sm" onClick={() => void res.mutate()}>Try again</Button>}
      />
    ) : (
      <VStack gap="sm" aria-busy="true" aria-label={`Loading ${what}`}>
        {Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
      </VStack>
    );
  }
  return (
    <VStack gap="lg">
      {failed && (
        <p role="alert" className="break-words text-[var(--text-xs)] text-[var(--fg)]">
          This could not be updated, so it may be out of date. {res.error?.message}
        </p>
      )}
      {children(res.data)}
    </VStack>
  );
}

export const accountName = (accounts: GraphAccount[], id: string): string => {
  const ref = accounts.find((a) => a.id === id)?.ref;
  return ref ? `AWS account ${ref}` : "AWS account";
};

/** When each account was read, and what was not read in it. */
export function GraphCoverageNotes({ accounts }: { accounts: GraphAccount[] }) {
  if (accounts.length === 0) return null;
  return (
    <ul aria-label="What was read" className="space-y-2 text-[var(--text-xs)] text-[var(--fg-muted)]">
      {accounts.map((a) => {
        const lines = gapLines(a);
        return (
          <li key={a.id}>
            <span className="font-medium text-[var(--fg)]">{accountName(accounts, a.id)}</span>
            {a.observedAt && <>, read by a scan <DateTime value={a.observedAt} variant="relative" /></>}
            {a.simulated && ". This is simulated data"}
            {lines.length === 0 ? (a.observedAt ? ". Everything this page uses was read." : "") : (
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {lines.map((l) => <li key={l} className="break-words">{l}</li>)}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export const nodeHref = (id: string) => `/dashboard/security-graph?node=${encodeURIComponent(id)}`;

export function NodeLink({ node }: { node: GraphNode }) {
  return <Link className="break-all font-medium underline" href={nodeHref(node.id)}>{node.name}</Link>;
}

export function StateBadge({ state }: { state: "confirmed" | "unknown" | "possible" }) {
  return state === "confirmed"
    ? <Badge size="xs" intent="info" title="Every condition was read and holds">Confirmed</Badge>
    : <Badge size="xs" intent="warning" title="Something that decides this was not read or could not be worked out">Not confirmed</Badge>;
}

/** One relationship as a sentence, with where it comes from. */
export function EdgeLine({ edge, nodes }: { edge: GraphEdge; nodes: Map<string, GraphNode> }) {
  const from = nodes.get(edge.from);
  const to = nodes.get(edge.to);
  if (!from || !to) return null;
  return (
    <div className="min-w-0 text-[var(--text-sm)] text-[var(--fg)]">
      <NodeLink node={from} /> {edgeText(edge)} <NodeLink node={to} />{" "}
      <StateBadge state={edge.state} />
      <ul className="mt-1 space-y-0.5 text-[var(--text-xs)] text-[var(--fg-muted)]">
        {edge.evidence.map((t) => <li key={t} className="break-words">{t}</li>)}
        <li className="break-words">Source: {edge.source}</li>
      </ul>
    </div>
  );
}

export function ScoreReasons({ reasons, label }: { reasons: ScoreReason[]; label: string }) {
  return (
    <ul aria-label={label} className="space-y-0.5 text-[var(--text-xs)] text-[var(--fg-muted)]">
      {reasons.map((r) => (
        <li key={r.code} className="break-words"><span className="tabular-nums text-[var(--fg)]">{r.points > 0 ? `+${r.points}` : r.points}</span> {r.text}</li>
      ))}
    </ul>
  );
}
