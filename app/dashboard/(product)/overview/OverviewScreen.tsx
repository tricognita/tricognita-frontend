"use client";

import * as React from "react";
import {
  Button,
  DateTime,
  EmptyState,
  ErrorState,
  PageHeader,
  Section,
  Skeleton,
  UnavailableState,
  VStack,
} from "@/lib/ui";
import {
  AssuranceCounts,
  AttentionList,
  DriftSummary,
  ProofLinks,
  ResourceNamesNotice,
  VerificationSummary,
} from "@/lib/product";
import { attentionItems, lastCompletedRun, nextVerificationAt } from "@/lib/domain";
import type { Query } from "@/lib/data";
import {
  useCloudAccounts,
  useControls,
  useDriftEvents,
  useEvidence,
  useExceptions,
  useRemediations,
  useReports,
  useResources,
  useVerificationRuns,
} from "@/lib/data";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";

/**
 * Overview — the customer's operational starting point.
 *
 * Answers six questions in order: what is the current state, what needs
 * attention, when was this last checked, what is running, has anything
 * drifted, and can I prove it. Everything below is a fact the product already
 * holds — no score, no projection, no invented metric.
 */

/** Renders the non-happy states every section shares, or its children. */
function SectionBody<T>({
  query,
  skeleton,
  children,
  unavailableMessage,
}: {
  query: Query<T>;
  skeleton: React.ReactNode;
  children: (data: T) => React.ReactNode;
  unavailableMessage: string;
}) {
  if (query.unavailable) return <UnavailableState willShow={unavailableMessage} />;
  if (query.isLoading) return <>{skeleton}</>;
  if (query.error) {
    return (
      <ErrorState
        title="We could not load this"
        description="The request did not complete. Nothing in your cloud changed."
        detail={query.error.message}
        action={
          <Button variant="secondary" size="sm" onClick={query.refresh}>
            Try again
          </Button>
        }
      />
    );
  }
  if (query.data === undefined) return <>{skeleton}</>;
  return <>{children(query.data)}</>;
}

function SkeletonRow({ count = 3, height = "h-16" }: { count?: number; height?: string }) {
  return (
    <div className="flex flex-col gap-2">
      {Array.from({ length: count }).map((_, i) => (
        <Skeleton key={i} className={`${height} w-full`} />
      ))}
    </div>
  );
}

export function OverviewScreen() {
  const { role } = useSession();
  const controls = useControls();
  const runs = useVerificationRuns();
  const drift = useDriftEvents();
  const exceptions = useExceptions();
  const remediations = useRemediations();
  const accounts = useCloudAccounts();
  const resources = useResources();
  const reports = useReports();
  const evidence = useEvidence();

  const canRunVerification = canDo(role, "runVerification");

  const lastRun = runs.data ? lastCompletedRun(runs.data) : undefined;
  const nextAt = controls.data ? nextVerificationAt(controls.data) : undefined;
  // An account that is readable but cannot answer some controls (PERMISSION_FAILURE) is still
  // connected; Operations and its own card say what it cannot check.
  const connectedAccounts =
    accounts.data?.filter(
      (a) =>
        a.connection === "CONNECTED" ||
        a.connection === "PERMISSION_FAILURE" ||
        a.connection === "PERMISSION_PARTIAL",
    ).length ?? 0;

  // Drift and exceptions are not served by the backend yet (they report "unavailable"),
  // and that must not hide the failing controls: with them missing, the list is built from
  // what IS known. Requiring them used to produce "Nothing needs attention" over five
  // failing controls.
  const attention =
    controls.data
      ? attentionItems({
          controls: controls.data,
          drift: drift.data ?? [],
          exceptions: exceptions.data ?? [],
          remediations: remediations.data ?? [],
          accounts: accounts.data,
          resources: resources.data,
        })
      : [];

  // "unavailable" sources are expected (not served yet) and handled above; a source that FAILED is named, so an
  // empty list is never read as "nothing needs attention" when part of the input is missing.
  const attentionGaps = [
    drift.error && "drift",
    exceptions.error && "exceptions",
    remediations.error && "fixes",
    accounts.error && "cloud accounts",
  ].filter(Boolean) as string[];

  return (
    <VStack gap="xl">
      <PageHeader
        title="Overview"
        description="What is passing, what needs attention, and what proves it."
        meta={
          <>
            <span>
              {/* Never "0 connected" for a list that could not be read: that is a fact this page does not have. */}
              {accounts.data
                ? `${connectedAccounts} cloud account${connectedAccounts === 1 ? "" : "s"} connected`
                : accounts.isLoading
                  ? "Checking cloud accounts…"
                  : "Cloud accounts could not be loaded"}
            </span>
            {lastRun && (
              <span>
                {/* A run that could not read the account is not a verification. */}
                {lastRun.state === "VERIFIED" ? "Last verified" : "Last verification did not complete"}{" "}
                <DateTime value={lastRun.finishedAt ?? lastRun.startedAt} variant="relative" />
              </span>
            )}
            {nextAt ? (
              <span>
                Scheduled verification window <DateTime value={nextAt} variant="relative" /> &middot; on-demand active
              </span>
            ) : (
              <span>On-demand verification &middot; run Verify now on any control</span>
            )}
          </>
        }
        actions={
          canRunVerification ? (
            <Button
              variant="secondary"
              size="sm"
              disabled
              title="A whole-baseline run is not available yet. Use Verify now on a control or a cloud account to re-check on demand."
            >
              Run verification
            </Button>
          ) : null
        }
      />

      <ResourceNamesNotice query={resources} />

      <Section
        eyebrow="Current state"
        title="Controls"
        description="Every control in your baseline, by its result at the last verification. A control is a normalized requirement that maps to one or more engine checks, so these counts differ from scan results and findings."
      >
        <SectionBody
          query={controls}
          unavailableMessage="Your control baseline and its current results."
          skeleton={
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
              {Array.from({ length: 6 }).map((_, i) => (
                <Skeleton key={i} className="h-20 w-full" />
              ))}
            </div>
          }
        >
          {(data) =>
            data.length === 0 ? (
              <EmptyState
                variant="bordered"
                title="No controls yet"
                description="Your baseline is set during onboarding, then verified for the first time."
              />
            ) : (
              <AssuranceCounts controls={data} drift={drift.data} />
            )
          }
        </SectionBody>
      </Section>

      <Section
        eyebrow="Attention"
        title="Needs attention"
        description="Ranked by urgency: a control that broke again comes before one that never passed."
      >
        <SectionBody
          query={controls}
          unavailableMessage="Controls and drift that need someone to act."
          skeleton={<SkeletonRow />}
        >
          {() => (
            <VStack gap="xs">
              {attentionGaps.length > 0 && (
                <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                  Partial list: {attentionGaps.join(", ")} could not be loaded, so items from them are not shown.
                </p>
              )}
              <AttentionList items={attention} />
            </VStack>
          )}
        </SectionBody>
      </Section>

      <Section
        eyebrow="Verification"
        title="Verification"
        description="A control's result is only as current as the run behind it."
      >
        <SectionBody
          query={runs}
          unavailableMessage="On-demand and scheduled verification runs."
          skeleton={<SkeletonRow count={2} height="h-20" />}
        >
          {(data) => <VerificationSummary runs={data} />}
        </SectionBody>
      </Section>

      <Section
        eyebrow="Drift"
        title="Drift"
        description="Controls that were verified and later failed again."
      >
        <SectionBody
          query={drift}
          unavailableMessage="Controls that stop meeting their expected state after being fixed."
          skeleton={<SkeletonRow count={2} />}
        >
          {(data) => (
            <DriftSummary
              drift={data}
              controls={controls.data ?? []}
              resources={resources.data ?? []}
            />
          )}
        </SectionBody>
      </Section>

      <Section
        eyebrow="Proof"
        title="Reports and evidence"
        description="What you can show a customer, an auditor or your board."
      >
        <SectionBody
          query={reports}
          unavailableMessage="Monthly assurance reports, customer review summaries and evidence records."
          skeleton={<SkeletonRow count={1} height="h-24" />}
        >
          {(data) => <ProofLinks reports={data} evidence={evidence.isLoading || evidence.unavailable ? [] : evidence.data} />}
        </SectionBody>
      </Section>
    </VStack>
  );
}
