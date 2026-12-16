"use client";

import Link from "next/link";
import {
  Button,
  Card,
  DateTime,
  EmptyState,
  ErrorState,
  HStack,
  PageHeader,
  Section,
  Skeleton,
  UnavailableState,
  VStack,
} from "@/lib/ui";
import {
  ControlStatusBadge,
  FindingStatusBadge,
  RemediationSteps,
  RemediationStatusBadge,
  ResourceNamesNotice,
  SeverityBadge,
} from "@/lib/product";
import { CONTROL_DOMAIN_LABEL, FINDING_STATUS, lastCompletedRun } from "@/lib/domain";
import {
  useCloudAccounts,
  useControl,
  useFinding,
  useRemediations,
  useResources,
  useVerificationRuns,
} from "@/lib/data";
import { accountForResource } from "@/lib/api/findings";
import { controlPanel } from "@/lib/finding-control";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";

function noFixCopy(automatedFixAvailable: boolean, hasSteps: boolean, hasGuidance: boolean): string {
  if (automatedFixAvailable) {
    return hasSteps
      ? "No fix has been requested for this finding yet. Follow the guidance below to remediate by hand, or request approval on the control page."
      : "No fix has been requested for this finding yet. Request one on the control page or apply the target state below.";
  }
  if (hasSteps || hasGuidance) {
    return "Customer-applied remediation: update the resource to match the target state below, then track & Verify now on the control page.";
  }
  return "No automated fix exists for this control. Apply the change in your cloud account and verify on the control page.";
}

/**
 * Finding detail — why one control is failing on one resource, and what closes it.
 *
 * Ordered as the reader asks: what is wrong, which control this belongs to,
 * which resource is affected, why it matters, how to fix it, and whether the
 * fix has been verified. The control link closes the loop back to the catalogue.
 */
export function FindingDetailScreen({ findingId }: { findingId: string }) {
  const { role } = useSession();
  const finding = useFinding(findingId);
  const control = useControl(finding.data?.controlId ?? "");
  const resources = useResources();
  const accounts = useCloudAccounts();
  const remediations = useRemediations();
  const runs = useVerificationRuns();

  if (finding.unavailable) {
    return <UnavailableState willShow="This finding, the resource it affects and the steps that resolve it." />;
  }
  if (finding.isLoading) {
    return (
      <VStack gap="lg" aria-busy="true" aria-label="Loading finding">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-40 w-full" />
      </VStack>
    );
  }
  if (finding.error) {
    return (
      <ErrorState
        title="We could not load this finding"
        description="The request did not complete. Nothing in your cloud changed."
        detail={finding.error.message}
        action={
          <Button variant="secondary" size="sm" onClick={finding.refresh}>
            Try again
          </Button>
        }
      />
    );
  }
  if (!finding.data) {
    return (
      <EmptyState
        variant="bordered"
        title="Finding not found"
        description="This finding is not recorded for your organisation. It may have been resolved and removed."
        action={
          <Link
            href="/dashboard/findings"
            className="text-[var(--text-sm)] underline underline-offset-2 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]"
          >
            Back to findings
          </Link>
        }
      />
    );
  }

  const f = finding.data;
  const c = control.data ?? undefined;
  const panel = controlPanel(f, control);
  const resource = resources.data?.find((r) => r.id === f.resourceId);
  const account = accountForResource(resource, accounts.data);
  const remediation = remediations.data?.find((r) => r.id === f.remediation?.id);
  const lastRun = runs.data ? lastCompletedRun(runs.data) : undefined;
  const isOpen = f.status !== "RESOLVED" && f.status !== "EXCEPTION";
  const automatedFixAvailable = Boolean(c?.remediationAvailable);

  return (
    <VStack gap="lg">
      <PageHeader
        breadcrumbs={[{ label: "Findings", href: "/dashboard/findings" }, { label: f.title }]}
        title={f.title}
        meta={
          <>
            {c && <span>{CONTROL_DOMAIN_LABEL[c.domain]}</span>}
            <span>
              First seen <DateTime value={f.firstSeenAt} variant="relative" />
            </span>
            <span>
              Last seen <DateTime value={f.lastSeenAt} variant="relative" />
            </span>
            {f.resolvedAt && (
              <span>
                Resolved <DateTime value={f.resolvedAt} variant="relative" />
              </span>
            )}
          </>
        }
        actions={
          canDo(role, "requestRemediation") && isOpen && automatedFixAvailable ? (
            <Link
              href={`/dashboard/controls/${encodeURIComponent(f.controlId)}`}
              className="inline-flex items-center rounded-[var(--radius-tight)] bg-[var(--brand-primary)] px-3 py-1.5 text-[var(--text-xs)] text-[var(--on-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]"
              title="Requests are made on the control: you name the resource and pick one of its allow-listed fixes."
            >
              Request a fix
            </Link>
          ) : null
        }
      />

      <ResourceNamesNotice query={resources} />

      <Section eyebrow="What is wrong" title="Status">
        <Card>
          <VStack gap="sm">
            <HStack gap="sm" align="center" className="flex-wrap">
              <FindingStatusBadge status={f.status} size="md" />
              <SeverityBadge severity={f.severity} size="sm" />
            </HStack>
            <p className="text-[var(--text-sm)] text-[var(--fg-muted)]">
              {FINDING_STATUS[f.status].meaning}
            </p>
            {f.status === "AWAITING_VERIFICATION" && (
              <p className="text-[var(--text-sm)] text-[var(--fg)]">
                A change has been applied. The next verification decides whether this closes — nothing
                is marked resolved until a check passes.
              </p>
            )}
            {/* A finding is where someone decides to act; the queue is where the
                action lives. Without this the only route between them was the
                sidebar. The remediation is named by its summary, never by its
                id — the reader does not need an internal reference to find it. */}
            {remediation ? (
              <VStack gap="xs">
                <p className="text-[var(--text-sm)] text-[var(--fg-muted)]">
                  Fix: {remediation.summary}
                  {remediation.outcome?.[0]?.message ? ` — ${remediation.outcome[0].message}` : ""}
                </p>
                <HStack gap="sm" align="center" className="flex-wrap">
                  <RemediationStatusBadge state={remediation.state} size="xs" />
                  <Link
                    href="/dashboard/remediation"
                    className="text-[var(--text-xs)] underline underline-offset-2 text-[var(--fg-muted)] hover:text-[var(--fg)] rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]"
                  >
                    Track this fix in the remediation queue
                  </Link>
                </HStack>
              </VStack>
            ) : (
              <p className="text-[var(--text-xs)] text-[var(--fg-subtle)]">
                {isOpen
                  ? noFixCopy(
                      automatedFixAvailable,
                      f.remediationSteps.length > 0,
                      Boolean(f.remediationText ?? f.expected ?? c?.expectedState),
                    )
                  : "No fix was recorded against this finding."}
              </p>
            )}
          </VStack>
        </Card>
      </Section>

      <Section
        eyebrow="Control"
        title="The control this belongs to"
        description="A finding is one resource failing one control."
      >
        {panel.kind === "loading" ? (
          <Skeleton className="h-24 w-full" />
        ) : panel.kind === "catalogue" ? (
          <Link
            href={`/dashboard/controls/${panel.control.id}`}
            className="block rounded-[var(--radius)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]"
          >
            <Card interactive>
              <VStack gap="xs">
                <HStack gap="sm" justify="between" align="start" className="flex-wrap">
                  <span className="text-[var(--text-sm)] font-medium text-[var(--fg)]">{panel.control.name}</span>
                  <ControlStatusBadge status={panel.control.status} reason={panel.control.notAssessedReason} size="xs" />
                </HStack>
                <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">{panel.control.expectedState}</p>
                <span className="font-mono text-[10px] text-[var(--fg-subtle)]">{panel.control.id}</span>
              </VStack>
            </Card>
          </Link>
        ) : panel.kind === "summary" ? (
          <Card>
            <VStack gap="xs">
              <span className="text-[var(--text-sm)] font-medium text-[var(--fg)]">{panel.name}</span>
              {panel.expected && <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">{panel.expected}</p>}
              <span className="font-mono text-[10px] text-[var(--fg-subtle)]">{panel.id}</span>
              <p className="text-[var(--text-xs)] text-[var(--fg-subtle)]">
                {panel.catalogue === "failed"
                  ? "The full control record could not be loaded, so its current status is not shown here."
                  : "This control is not in your catalogue, so its current status is not shown here."}
              </p>
              {panel.catalogue === "failed" && (
                <div>
                  <Button variant="secondary" size="sm" onClick={control.refresh}>Try again</Button>
                </div>
              )}
            </VStack>
          </Card>
        ) : (
          <EmptyState variant="compact" title="Control not available" />
        )}
      </Section>

      <Section eyebrow="Affected resource" title="Resource">
        {resource ? (
          <Card>
            <dl className="grid gap-3 sm:grid-cols-2">
              <Field label="Resource">{resource.label}</Field>
              <Field label="Type">{`${resource.type} · ${resource.service}`}</Field>
              <Field label="Region">{resource.regionLabel}</Field>
              <Field label="Cloud account">
                {account ? `${account.alias} · ${account.accountIdMasked}` : "—"}
              </Field>
            </dl>
          </Card>
        ) : (
          <EmptyState variant="compact" title="Resource details not available" />
        )}
      </Section>

      {(f.observed || f.expected) && (
        <Section eyebrow="Evidence" title="What was found">
          <Card>
            <dl className="grid gap-3 sm:grid-cols-2">
              {f.observed && <Field label="Observed">{f.observed}</Field>}
              {f.expected && <Field label="Expected">{f.expected}</Field>}
            </dl>
          </Card>
        </Section>
      )}

      {c && (
        <Section eyebrow="Why it matters" title="Why it matters">
          <Card>
            <p className="text-[var(--text-sm)] text-[var(--fg-muted)]">{c.whyItMatters}</p>
          </Card>
        </Section>
      )}

      <Section
        eyebrow="Remediation"
        title="How to fix it"
        description={
          f.remediationSteps.length > 0
            ? "Apply these steps in your cloud account, then trigger Verify now on the control page."
            : "Update the resource to the target state below, then record the fix and click Verify now on the control page."
        }
      >
        <VStack gap="sm">
          <RemediationSteps steps={f.remediationSteps} />
          {(f.remediationText || f.expected || c?.expectedState || f.remediationUrl) && (
            <Card>
              <VStack gap="xs">
                <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--fg-muted)]">
                  Guidance &amp; verification workflow
                </span>
                {(f.remediationText || f.expected || c?.expectedState) && (
                  <p className="text-[var(--text-sm)] text-[var(--fg)]">
                    {f.remediationText ?? f.expected ?? c?.expectedState}
                  </p>
                )}
                <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                  Once fixed in your cloud account, open the control page to record approval / notes and trigger an on-demand re-check (Verify now).
                </p>
                <HStack gap="md" className="pt-1 flex-wrap">
                  <Link
                    href={`/dashboard/controls/${encodeURIComponent(f.controlId)}`}
                    className="text-[var(--text-xs)] font-medium text-[var(--fg)] underline"
                  >
                    Open control &amp; Verify now
                  </Link>
                  {f.remediationUrl && (
                    <a
                      href={f.remediationUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[var(--text-xs)] text-[var(--accent)] hover:underline"
                    >
                      Reference documentation &rarr;
                    </a>
                  )}
                </HStack>
              </VStack>
            </Card>
          )}
          {automatedFixAvailable && (
            <p className="text-[var(--text-xs)] text-[var(--fg-subtle)]">
              An automated fix exists for this control. It is requested on the control&rsquo;s page, needs a
              second person&rsquo;s approval, and only works if an administrator has switched that fix on
              under Remediation.
            </p>
          )}
        </VStack>
      </Section>

      <Section eyebrow="Verification" title="Verification">
        <Card density="compact">
          {runs.unavailable ? (
            <span className="text-[var(--text-sm)] text-[var(--fg-muted)]">
              Verification information is not available yet.
            </span>
          ) : runs.isLoading ? (
            <Skeleton className="h-10 w-full" />
          ) : lastRun ? (
            <VStack gap="xs">
              <span className="text-[var(--text-sm)] text-[var(--fg)]">
                Last verification <DateTime value={lastRun.finishedAt ?? lastRun.startedAt} variant="both" />
              </span>
              <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                {f.status === "RESOLVED"
                  ? "This finding closed when the control passed again."
                  : "This finding closes only when the control passes a verification run."}
              </span>
              {c && (
                <Link
                  href={`/dashboard/controls/${c.id}`}
                  className="text-[var(--text-xs)] underline underline-offset-2 rounded-sm w-fit focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]"
                >
                  See this control&rsquo;s history
                </Link>
              )}
            </VStack>
          ) : (
            <span className="text-[var(--text-sm)] text-[var(--fg-muted)]">
              No verification run has completed yet.
            </span>
          )}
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
