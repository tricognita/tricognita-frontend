"use client";

import * as React from "react";
import Link from "next/link";
import { Button, Card, DateTime, EmptyState, ErrorState, HStack, PageHeader, Section, Skeleton, VStack } from "@/lib/ui";
import { fetchFindingDetail, frameworkLabels, remediationLines, type ApiFinding } from "@/lib/api/current-findings";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";
import { FindingState, SeverityText } from "../FindingState";
import { ExplainFindingPanel } from "./ExplainFindingPanel";
import { FindingTicketPanel } from "./FindingTicketPanel";
import { OwnershipPanel } from "./OwnershipPanel";

type Load =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "missing" }
  | { state: "ready"; finding: ApiFinding };

/** Finding detail: state, resource, remediation guidance and provenance (evidence id, last scan id). */
export function CurrentFindingDetailScreen({ findingId }: { findingId: string }) {
  const { role } = useSession();
  const [load, setLoad] = React.useState<Load>({ state: "loading" });
  const [nonce, setNonce] = React.useState(0);

  React.useEffect(() => {
    let live = true;
    setLoad({ state: "loading" });
    fetchFindingDetail(findingId)
      .then((f) => {
        if (live) setLoad(f ? { state: "ready", finding: f } : { state: "missing" });
      })
      .catch((e: unknown) => {
        if (live) setLoad({ state: "error", message: e instanceof Error ? e.message : String(e) });
      });
    return () => {
      live = false;
    };
  }, [findingId, nonce]);

  if (load.state === "loading") {
    return (
      <VStack gap="lg" aria-busy="true" aria-label="Loading finding">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-40 w-full" />
      </VStack>
    );
  }
  if (load.state === "error") {
    return (
      <ErrorState
        title="We could not load this finding"
        description="The request did not complete. Nothing in your cloud changed."
        detail={load.message}
        action={
          <Button variant="secondary" size="sm" onClick={() => setNonce((n) => n + 1)}>
            Try again
          </Button>
        }
      />
    );
  }
  if (load.state === "missing") {
    return (
      <EmptyState
        variant="bordered"
        title="Finding not found"
        description="This finding is not recorded for your organisation."
        action={
          <Link href="/dashboard/findings?view=checks" className="text-[var(--text-sm)] underline underline-offset-2">
            Back to findings
          </Link>
        }
      />
    );
  }

  const f = load.finding;
  const steps = remediationLines(f.remediation);
  const frameworks = frameworkLabels(f.frameworks);
  const actionable = f.status === "open";
  const controlHref = f.controlId ? `/dashboard/controls/${encodeURIComponent(f.controlId)}` : null;
  const linkCls = "text-[var(--text-xs)] underline underline-offset-2";

  return (
    <VStack gap="lg">
      <PageHeader
        breadcrumbs={[{ label: "Findings", href: "/dashboard/findings?view=checks" }, { label: f.title || f.checkId }]}
        title={f.title || f.checkId}
        meta={
          <>
            <span>First seen <DateTime value={f.firstSeenAt} variant="relative" /></span>
            <span>Last seen <DateTime value={f.lastSeenAt} variant="relative" /></span>
            {f.fixedAt && <span>Fixed <DateTime value={f.fixedAt} variant="relative" /></span>}
          </>
        }
        actions={
          actionable ? (
            <HStack gap="sm">
              {canDo(role, "requestRemediation") && controlHref && (
                <Link href={controlHref} className={linkCls}>Request remediation</Link>
              )}
              {canDo(role, "manageExceptions") && (
                <Link href="/dashboard/assurance/exceptions" className={linkCls}>Request an exception</Link>
              )}
            </HStack>
          ) : null
        }
      />

      <Section eyebrow="What is wrong" title="Status">
        <Card>
          <VStack gap="sm">
            <HStack gap="sm" align="center" className="flex-wrap">
              <FindingState finding={f} />
              <SeverityText severity={f.severity} />
            </HStack>
            {f.reason && <p className="text-[var(--text-sm)] text-[var(--fg-muted)]">{f.reason}</p>}
          </VStack>
        </Card>
      </Section>

      <ExplainFindingPanel key={f.id} findingId={f.id} />

      <Section eyebrow="Ownership" title="Who is working on it">
        <OwnershipPanel
          key={f.id}
          finding={f}
          onSaved={(finding) => setLoad({ state: "ready", finding })}
          onReload={() => setNonce((n) => n + 1)}
        />
      </Section>

      <FindingTicketPanel key={f.id} findingId={f.id} />

      <Section eyebrow="Affected resource" title="Resource">
        <Card>
          <dl className="grid gap-3 sm:grid-cols-2">
            <Field label="Resource">{f.resource.label || "Account-level"}</Field>
            <Field label="Type">{f.resource.type || "—"}</Field>
            <Field label="Region">{f.resource.region || "—"}</Field>
            <Field label="Account">{f.account.ref}</Field>
            <Field label="Check">{f.checkId}</Field>
            <Field label="Control">
              {controlHref ? <Link href={controlHref} className="underline underline-offset-2">{f.controlId}</Link> : "—"}
            </Field>
          </dl>
        </Card>
      </Section>

      <Section eyebrow="Remediation" title="How to fix it">
        {steps.length > 0 ? (
          <Card>
            <ol className="list-decimal space-y-1 pl-5 text-[var(--text-sm)]">
              {steps.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ol>
          </Card>
        ) : (
          <EmptyState variant="compact" title="No remediation guidance recorded for this check" />
        )}
      </Section>

      {frameworks.length > 0 && (
        <Section eyebrow="Compliance" title="Frameworks">
          <Card density="compact">
            <ul className="flex flex-wrap gap-2 text-[var(--text-xs)]">
              {frameworks.map((x, i) => (
                <li key={i} className="rounded border border-[var(--border)] px-2 py-0.5">{x}</li>
              ))}
            </ul>
          </Card>
        </Section>
      )}

      <Section eyebrow="Provenance" title="Where this comes from">
        <Card density="compact">
          <dl className="grid gap-3 sm:grid-cols-2">
            <Field label="Engine">{f.engine}</Field>
            <Field label="Last assessment">{f.lastAssessment}</Field>
            <Field label="Last scan id"><span className="font-mono">{f.lastScanId ?? "—"}</span></Field>
            <Field label="Evidence id"><span className="font-mono">{f.evidenceId ?? "Not yet sealed"}</span></Field>
          </dl>
        </Card>
      </Section>
    </VStack>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]">{label}</dt>
      <dd className="text-[var(--text-sm)] text-[var(--fg)]">{children}</dd>
    </div>
  );
}
