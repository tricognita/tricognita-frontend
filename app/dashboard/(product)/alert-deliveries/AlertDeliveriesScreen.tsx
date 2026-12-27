"use client";

import { useRef, useState } from "react";
import useSWR from "swr";
import {
  Badge,
  Button,
  Card,
  DataTable,
  DateTime,
  EmptyState,
  ErrorState,
  HStack,
  PageHeader,
  Section,
  Skeleton,
  VStack,
} from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { isDeniedError } from "@/lib/api/client";
import {
  NEEDS_ATTENTION,
  REASON_MAX,
  STATUS_INTENT,
  STATUS_LABEL,
  explainDelivery,
  fetchAlertDeliveries,
  reasonProblem,
  redriveAlertDelivery,
  type AlertDelivery,
  type AlertDeliveryPage,
} from "@/lib/api/alert-deliveries";
import { isAdminRole } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";

/**
 * Alert delivery: did each alert reach its destination?
 *
 * Every row shows the server's status in plain words. "Delivered" appears only for a delivery the destination
 * acknowledged; "Uncertain" means the destination may have received the alert and we could not confirm it. An
 * administrator can send a failed or uncertain alert again; the server decides who may, and a row that was queued is
 * "Queued", never "Delivered". The page shows no destination address, payload or provider text: the API does not
 * return them.
 */

const PAGE_SIZE = 50;
const INPUT =
  "rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-[var(--text-sm)] text-[var(--fg)] w-full";
const LABEL = "text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]";

type Filter = "attention" | "all";

function SendAgainForm({
  delivery,
  onClose,
  onQueued,
}: {
  delivery: AlertDelivery;
  onClose: () => void;
  onQueued: () => void;
}) {
  const [reason, setReason] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const needsConfirm = delivery.requiresDuplicateConfirmation;
  const valid = reasonProblem(reason) === null && (!needsConfirm || understood);

  async function submit() {
    // `busy` disables the button only after the next render; a second click in that gap would send the request twice.
    if (inFlight.current || !valid) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await redriveAlertDelivery(delivery.id, reason, needsConfirm && understood);
      onQueued();
    } catch (e) {
      // The form and the typed reason stay, so the reader can correct and retry.
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Card>
      <VStack gap="sm">
        <div role="group" aria-label={`Send again: ${delivery.routeName}`} className="flex flex-col gap-2">
          <span className="text-[var(--text-sm)] font-medium text-[var(--fg)]">Send again to {delivery.routeName}</span>
          {needsConfirm && (
            <p role="note" className="text-[var(--text-xs)] text-[var(--fg)]">
              <strong>This may send a duplicate.</strong> The original alert may already have reached the destination;
              Tricognita could not confirm it either way. Check the destination before sending again.
            </p>
          )}
          <label className="flex flex-col gap-1">
            <span className={LABEL}>Reason (recorded in the audit trail)</span>
            <textarea
              aria-label="Reason for sending this alert again"
              className={INPUT}
              rows={2}
              maxLength={REASON_MAX}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            <span className="text-[10px] text-[var(--fg-subtle)]">10 to {REASON_MAX} characters.</span>
          </label>
          {needsConfirm && (
            <label className="flex items-center gap-2 text-[var(--text-xs)] text-[var(--fg)]">
              <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
              I understand this may send a duplicate
            </label>
          )}
          <HStack gap="sm">
            <Button size="sm" disabled={busy || !valid} onClick={() => void submit()}>
              {busy ? "Sending…" : "Confirm send again"}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
          </HStack>
          {error && (
            <p role="alert" className="text-[var(--text-xs)] text-[var(--fg)] break-words">
              {error}
            </p>
          )}
        </div>
      </VStack>
    </Card>
  );
}

export function AlertDeliveriesScreen() {
  const { role, isLoading: sessionLoading } = useSession();
  const mayRedrive = isAdminRole(role); // ADMIN; the server decides again (and needs MFA)
  const [filter, setFilter] = useState<Filter>("attention");
  const [more, setMore] = useState<{ key: string; pages: AlertDeliveryPage[] }>({ key: "", pages: [] });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [sending, setSending] = useState<AlertDelivery | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const statuses = filter === "attention" ? NEEDS_ATTENTION : undefined;
  const cacheKey = `alert-deliveries:${filter}`;
  const list = useSWR(cacheKey, () => fetchAlertDeliveries({ statuses, limit: PAGE_SIZE }), {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
    // Queued and sending rows change on their own; refresh while any is on screen.
    refreshInterval: (d) => (d?.deliveries.some((x) => x.status === "pending" || x.status === "in_flight") ? 15_000 : 0),
  });

  const extra = more.key === cacheKey ? more.pages : [];
  const rows: AlertDelivery[] = [...(list.data?.deliveries ?? []), ...extra.flatMap((p) => p.deliveries)];
  const nextCursor = extra.length > 0 ? extra[extra.length - 1].nextCursor : (list.data?.nextCursor ?? null);

  async function loadMore() {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await fetchAlertDeliveries({ statuses, limit: PAGE_SIZE, before: nextCursor });
      setMore({ key: cacheKey, pages: [...extra, page] });
    } catch (e) {
      setMoreError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingMore(false);
    }
  }

  function refresh() {
    setMore({ key: "", pages: [] });
    void list.mutate();
  }

  const columns: Column<AlertDelivery>[] = [
    {
      id: "status",
      header: "Status",
      mobile: "status",
      width: "w-[110px]",
      cell: (d) => (
        <Badge intent={STATUS_INTENT[d.status]} size="xs">
          {STATUS_LABEL[d.status]}
        </Badge>
      ),
    },
    {
      id: "route",
      header: "Route",
      mobile: "title",
      cell: (d) => (
        <VStack gap="xs" className="min-w-0">
          <span className="text-[var(--text-sm)] font-medium text-[var(--fg)] break-words">{d.routeName}</span>
          <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">{d.routeType}</span>
        </VStack>
      ),
    },
    { id: "attempts", header: "Attempts", mobile: "supporting", cell: (d) => d.attempts },
    {
      id: "times",
      header: "When",
      mobile: "supporting",
      cell: (d) => (
        <VStack gap="xs">
          <span className="text-[var(--text-xs)]">
            Raised <DateTime value={d.createdAt} variant="both" />
          </span>
          {d.finishedAt && (
            <span className="text-[var(--text-xs)]">
              Ended <DateTime value={d.finishedAt} variant="both" />
            </span>
          )}
          {d.nextAttemptAt && d.status === "pending" && (
            <span className="text-[var(--text-xs)]">
              Next try <DateTime value={d.nextAttemptAt} variant="both" />
            </span>
          )}
        </VStack>
      ),
    },
    {
      id: "what",
      header: "What happened",
      mobile: "supporting",
      cell: (d) => {
        const e = explainDelivery(d);
        return (
          <VStack gap="xs">
            <span className="text-[var(--text-xs)] text-[var(--fg)]">{e.meaning}</span>
            <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">{e.action}</span>
          </VStack>
        );
      },
    },
  ];
  if (mayRedrive) {
    columns.push({
      id: "action",
      header: "Action",
      mobile: "supporting",
      cell: (d) =>
        d.redrivable ? (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setNotice(null);
              setSending(d);
            }}
          >
            Send again
          </Button>
        ) : null,
    });
  }

  const denied = isDeniedError(list.error);

  return (
    <VStack gap="lg">
      <PageHeader title="Alert delivery" description="Whether each alert reached its destination." />
      <Section
        eyebrow="Operations"
        title="Deliveries"
        description="Failed and uncertain alerts are listed first."
        spacing="sm"
        actions={
          <HStack gap="xs" role="group" aria-label="Show">
            <Button
              size="sm"
              variant={filter === "attention" ? "secondary" : "ghost"}
              aria-pressed={filter === "attention"}
              onClick={() => setFilter("attention")}
            >
              Failed and uncertain
            </Button>
            <Button
              size="sm"
              variant={filter === "all" ? "secondary" : "ghost"}
              aria-pressed={filter === "all"}
              onClick={() => setFilter("all")}
            >
              All deliveries
            </Button>
          </HStack>
        }
      >
        <VStack gap="sm">
          {notice && (
            <p role="status" className="text-[var(--text-sm)] text-[var(--fg)]">
              {notice}
            </p>
          )}
          {sending && mayRedrive && (
            <SendAgainForm
              key={sending.id}
              delivery={sending}
              onClose={() => setSending(null)}
              onQueued={() => {
                setSending(null);
                setNotice("Queued for redelivery. It has not been delivered yet; its status here will update.");
                refresh();
              }}
            />
          )}
          {sessionLoading || list.isLoading ? (
            <Skeleton className="h-24 w-full" />
          ) : denied ? (
            <ErrorState
              title="You do not have access to alert delivery status"
              description="Your account is not allowed to see this. Ask an administrator if you need it."
            />
          ) : list.error ? (
            <ErrorState
              title="We could not load alert deliveries"
              description="The request did not complete. Nothing was changed."
              action={
                <Button variant="secondary" size="sm" onClick={() => refresh()}>
                  Try again
                </Button>
              }
            />
          ) : rows.length === 0 ? (
            <EmptyState
              variant="bordered"
              title={filter === "attention" ? "No failed or uncertain deliveries" : "No alert deliveries yet"}
              description={
                filter === "attention"
                  ? "Every alert that has been sent was delivered, or is still on its way."
                  : "Alerts appear here once a finding matches an alert route."
              }
            />
          ) : (
            <>
              <DataTable caption="Alert deliveries" rows={rows} columns={columns} getRowKey={(d) => d.id} />
              {nextCursor && (
                <HStack gap="sm" align="center">
                  <Button size="sm" variant="secondary" disabled={loadingMore} onClick={() => void loadMore()}>
                    {loadingMore ? "Loading…" : "Load more"}
                  </Button>
                  <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">Showing {rows.length}; there are more.</span>
                </HStack>
              )}
              {moreError && (
                <p role="alert" className="text-[var(--text-xs)] text-[var(--fg)] break-words">
                  More deliveries could not be loaded. {moreError}
                </p>
              )}
            </>
          )}
        </VStack>
      </Section>
    </VStack>
  );
}
