"use client";

import * as React from "react";
import Link from "next/link";
import useSWR from "swr";
import {
  AuthorizingState,
  Badge,
  Button,
  Card,
  DateTime,
  EmptyState,
  ErrorState,
  HStack,
  NotAuthorizedState,
  PageHeader,
  Section,
  Skeleton,
  Timeline,
  TimelineItem,
  VStack,
} from "@/lib/ui";
import { ASSET_STATE_LABEL, type AssetState } from "@/lib/api/assets";
import { isDeniedError } from "@/lib/api/client";
import type { ThreatContext } from "@/lib/api/threat-context";
import {
  THREAT_REASON_MAX,
  changeDetectionStatus,
  fetchDetectionDetail,
  linkedAssetHref,
  normalizeSeverity,
  sourceLabel,
  statusErrorText,
  type ThreatDetection,
  type ThreatDetectionDetail,
  type ThreatResourceLink,
  type ThreatStatus,
} from "@/lib/api/threats";
import { useCloudAccounts } from "@/lib/data";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";
import { SeverityText } from "../../findings/FindingState";
import { SourceCoveragePanel } from "../DetectionsSection";
import { ThreatContextSection } from "./ThreatContextSection";

const TEXTAREA =
  "w-full rounded-[var(--radius-tight)] border border-[var(--border)] bg-transparent px-3 py-2 text-[var(--text-sm)] text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]";

const LABEL = "text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]";

function assetStateBadge(state: string): { label: string; intent: "info" | "warning" | "neutral" } {
  if (state === "present") return { label: ASSET_STATE_LABEL.present, intent: "info" };
  if (state === "not_found") return { label: ASSET_STATE_LABEL.not_found, intent: "neutral" };
  if (state === "not_confirmed") return { label: ASSET_STATE_LABEL.not_confirmed, intent: "warning" };
  return { label: state || (ASSET_STATE_LABEL.not_confirmed satisfies AssetState extends string ? string : never), intent: "warning" };
}

export function ThreatDetailScreen({ detectionId }: { detectionId: string }) {
  const { role, isLoading: sessionLoading } = useSession();
  const accounts = useCloudAccounts();
  const allowed = canDo(role, "viewFindings");
  const mayChangeStatus = canDo(role, "manageExceptions");

  const detail = useSWR<ThreatDetectionDetail | null, Error>(
    !sessionLoading && allowed ? `threat-detection:${detectionId}` : null,
    () => fetchDetectionDetail(detectionId),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  if (sessionLoading) return <AuthorizingState />;
  if (!allowed) {
    return (
      <VStack gap="lg">
        <PageHeader breadcrumbs={[{ label: "Threats", href: "/dashboard/threats" }, { label: "Detection" }]} title="Detection" />
        <NotAuthorizedState subject="threat detections" askWho="an administrator" />
      </VStack>
    );
  }
  if (detail.isLoading) {
    return (
      <VStack gap="lg" aria-busy="true" aria-label="Loading detection">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-40 w-full" />
      </VStack>
    );
  }
  if (isDeniedError(detail.error)) {
    return (
      <VStack gap="lg">
        <PageHeader breadcrumbs={[{ label: "Threats", href: "/dashboard/threats" }, { label: "Detection" }]} title="Detection" />
        <ErrorState variant="denied" title="You do not have access to this detection" description="Your role is not permitted to read this. Ask an administrator if you need it." />
      </VStack>
    );
  }
  if (detail.error) {
    return (
      <ErrorState
        title="We could not load this detection"
        description="The request did not complete. Nothing in your cloud changed."
        detail={detail.error.message}
        action={<Button variant="secondary" size="sm" onClick={() => void detail.mutate()}>Try again</Button>}
      />
    );
  }
  if (!detail.data) {
    return (
      <EmptyState
        variant="bordered"
        title="Detection not found"
        description="This detection is not recorded for your organisation."
        action={<Link href="/dashboard/threats" className="text-[var(--text-sm)] underline underline-offset-2">Back to threats</Link>}
      />
    );
  }

  const data = detail.data;
  const d = data.detection;
  const sev = normalizeSeverity(d.severity);
  const context = (data as ThreatDetectionDetail & { context?: ThreatContext }).context;
  const accountName = (id: string) => {
    const match = accounts.data?.find((a) => a.id === id);
    return match ? match.alias || match.accountIdMasked : `Account ${id.slice(0, 8)}`;
  };
  const unreadStates = data.source_states.filter((s) => s.state !== "assessed");

  const handleUpdated = async (updated: ThreatDetection) => {
    await detail.mutate({ ...data, detection: updated }, { revalidate: false });
  };

  return (
    <VStack gap="lg">
      <PageHeader
        breadcrumbs={[{ label: "Threats", href: "/dashboard/threats" }, { label: d.title || d.rule_id }]}
        title={d.title || d.rule_id}
        meta={
          <>
            <span>{sourceLabel(d.source)}</span>
            <span>First seen <DateTime value={d.first_seen_at} variant="relative" /></span>
            <span>Last seen <DateTime value={d.last_seen_at} variant="relative" /></span>
            <span className="tabular-nums">{d.event_count} {d.event_count === 1 ? "event" : "events"}</span>
          </>
        }
      />

      {unreadStates.length > 0 && (
        <SourceCoveragePanel states={data.source_states} accountName={accountName} />
      )}

      <Section title="Status">
        <Card>
          <VStack gap="md">
            <HStack gap="sm" align="center" wrap>
              <Badge intent={d.status === "open" ? "danger" : d.status === "closed" ? "neutral" : "warning"} size="sm">
                {d.status === "open" ? "Open" : d.status === "closed" ? "Closed" : "Unknown"}
              </Badge>
              {sev === "unknown" ? <Badge intent="neutral" size="xs">Unknown severity</Badge> : <SeverityText severity={sev} />}
              <span className="text-[var(--text-xs)] text-[var(--fg-muted)] font-mono break-all">
                Rule {d.rule_id} (v{d.rule_version})
              </span>
            </HStack>

            <dl className="grid gap-3 sm:grid-cols-2">
              <Field label="Account">{accountName(d.connection_id)}</Field>
              <Field label="Region">{d.region || "Not recorded"}</Field>
              <Field label="First seen"><DateTime value={d.first_seen_at} variant="both" /></Field>
              <Field label="Last seen"><DateTime value={d.last_seen_at} variant="both" /></Field>
            </dl>

            {(d.status_reason || d.status_updated_by || d.status_updated_at) && (
              <div className="border-t border-[var(--border-subtle)] pt-3">
                <p className={LABEL}>Last status change</p>
                {d.status_reason && <p className="mt-1 whitespace-pre-wrap break-words text-[var(--text-sm)] text-[var(--fg)]">{d.status_reason}</p>}
                <p className="mt-1 text-[var(--text-xs)] text-[var(--fg-muted)]">
                  {d.status_updated_by ? `By ${d.status_updated_by}` : "Updated"}
                  {d.status_updated_at ? <> · <DateTime value={d.status_updated_at} variant="both" /></> : null}
                </p>
              </div>
            )}

            {mayChangeStatus && (
              <StatusChangeForm
                key={`${d.id}:${d.status}`}
                detection={d}
                onUpdated={handleUpdated}
              />
            )}
          </VStack>
        </Card>
      </Section>

      <ThreatContextSection context={context} />

      <Section title="Who">
        <Card>
          <VStack gap="xs">
            <p className="break-all text-[var(--text-sm)] text-[var(--fg)]">{d.principal || "Not recorded"}</p>
            {data.linked_principal && <LinkedAssetRow link={data.linked_principal} />}
          </VStack>
        </Card>
      </Section>

      <Section title="Resources">
        <Card>
          <VStack gap="md">
            {data.linked_resources.length > 0 && (
              <VStack gap="xs">
                <p className={LABEL}>Linked assets</p>
                <ul className="space-y-2">
                  {data.linked_resources.map((r) => (
                    <li key={r.id}>
                      <LinkedAssetRow link={r} />
                    </li>
                  ))}
                </ul>
                {data.links_truncated && (
                  <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">Only the first linked assets are shown.</p>
                )}
              </VStack>
            )}

            <VStack gap="xs">
              <p className={LABEL}>Reported references</p>
              {d.resources.length === 0 ? (
                <p className="text-[var(--text-sm)] text-[var(--fg-muted)]">No resources recorded.</p>
              ) : (
                <ul className="space-y-1">
                  {d.resources.map((res, idx) => (
                    <li key={`${res}-${idx}`} className="break-all font-mono text-[var(--text-xs)] text-[var(--fg)]">
                      {res}
                    </li>
                  ))}
                </ul>
              )}
            </VStack>
          </VStack>
        </Card>
      </Section>

      <Section title="Event timeline">
        <Card>
          {data.events.length === 0 ? (
            <EmptyState variant="compact" title="No events recorded for this detection" />
          ) : (
            <VStack gap="sm">
              <Timeline density="comfortable">
                {data.events.map((ev) => (
                  <TimelineItem
                    key={ev.id}
                    intent={ev.error_code ? "warning" : "info"}
                    time={<DateTime value={ev.event_time} variant="both" />}
                    title={<span className="break-words text-[var(--fg)]">{ev.event_name || "Event"}</span>}
                  >
                    <VStack gap="xs" className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                      <p className="break-words">
                        {sourceLabel(ev.source)} · {ev.event_source || "Unknown service"} · {ev.region || "Unknown region"}
                        {ev.error_code ? <> · <span className="text-[var(--status-warning)]">Error: {ev.error_code}</span></> : null}
                      </p>
                      <p className="break-all">
                        Who: {ev.principal || "Not recorded"} · IP: {ev.source_ip || "Not recorded"}
                      </p>
                      {ev.user_agent && <p className="break-words">Client: {ev.user_agent}</p>}
                      {ev.resources.length > 0 && (
                        <p className="break-all font-mono text-[var(--fg-subtle)]">
                          Resources: {ev.resources.join(", ")}
                        </p>
                      )}
                      <p className="break-all font-mono text-[var(--fg-subtle)]">Event ID: {ev.event_id}</p>
                    </VStack>
                  </TimelineItem>
                ))}
              </Timeline>
              {data.events_truncated && (
                <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">Only the first 200 events are shown.</p>
              )}
            </VStack>
          )}
        </Card>
      </Section>
    </VStack>
  );
}

function LinkedAssetRow({ link }: { link: ThreatResourceLink }) {
  const st = assetStateBadge(link.state);
  return (
    <div className="flex flex-wrap items-center gap-2 min-w-0">
      <Link
        href={linkedAssetHref(link)}
        className="break-words text-[var(--text-sm)] font-medium text-[var(--fg)] underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)] rounded-sm"
      >
        {link.name || link.id}
      </Link>
      <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">
        {[link.resource_type, link.region].filter(Boolean).join(" · ") || "Asset"}
      </span>
      <Badge intent={st.intent} size="xs">{st.label}</Badge>
    </div>
  );
}

function StatusChangeForm({
  detection,
  onUpdated,
}: {
  detection: ThreatDetection;
  onUpdated: (updated: ThreatDetection) => Promise<void>;
}) {
  const nextStatus: ThreatStatus = detection.status === "open" ? "closed" : "open";
  const actionLabel = nextStatus === "closed" ? "Close detection" : "Open again";
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [saved, setSaved] = React.useState<string | null>(null);
  const inFlight = React.useRef(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    const trimmed = reason.trim();
    if (!trimmed) {
      setError("Enter a reason before saving.");
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const updated = await changeDetectionStatus(detection.id, nextStatus, trimmed);
      setReason("");
      setSaved(nextStatus === "closed" ? "Detection closed." : "Detection opened again.");
      await onUpdated(updated);
    } catch (err) {
      setError(statusErrorText(err));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} noValidate aria-label={actionLabel} className="border-t border-[var(--border-subtle)] pt-3">
      <VStack gap="sm">
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Reason (required, up to {THREAT_REASON_MAX} characters)</span>
          <textarea
            className={TEXTAREA}
            rows={2}
            maxLength={THREAT_REASON_MAX}
            required
            value={reason}
            disabled={busy}
            onChange={(e) => {
              setReason(e.target.value);
              setError(null);
              setSaved(null);
            }}
            placeholder={nextStatus === "closed" ? "Why is this detection being closed?" : "Why is this detection being opened again?"}
          />
          <span className="text-[10px] text-[var(--fg-subtle)] tabular-nums">
            {reason.length} / {THREAT_REASON_MAX}
          </span>
        </label>
        {error && <p role="alert" className="text-[var(--text-xs)] text-[var(--status-danger)]">{error}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" size="sm" variant={nextStatus === "closed" ? "primary" : "secondary"} loading={busy} disabled={busy || !reason.trim()}>
            {actionLabel}
          </Button>
          <span role="status" className="text-[var(--text-xs)] text-[var(--fg-muted)]">{saved ?? ""}</span>
        </div>
      </VStack>
    </form>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className={LABEL}>{label}</dt>
      <dd className="break-words text-[var(--text-sm)] text-[var(--fg)]">{children}</dd>
    </div>
  );
}
