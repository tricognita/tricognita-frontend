"use client";

import * as React from "react";
import useSWR from "swr";
import { Badge, Button, DateTime, Drawer, ErrorState, HStack, Skeleton, VStack } from "@/lib/ui";
import { isDeniedError } from "@/lib/api/client";
import {
  CHANGE_WHO_PARTIAL_PERIOD_PREFIX,
  CHANGE_WHO_TRUNCATED_TEXT,
  changeWhoPath,
  changeWhoReasonText,
  changeWhoSummaryText,
  fetchChangeWho,
  type ChangeWhoEvent,
  type ChangeWhoResponse,
} from "@/lib/api/change-attribution";
import type { InventoryChange, InventoryScan } from "@/lib/api/inventory-changes";
import { NotImplementedError } from "@/lib/data/types";

const SWR_OPTS = { revalidateOnFocus: false, shouldRetryOnError: false } as const;

const STATE_BADGE: Record<ChangeWhoResponse["state"], { label: string; intent: "info" | "neutral" | "warning" }> = {
  found: { label: "Recorded actions found", intent: "info" },
  none_found: { label: "None found in read period", intent: "neutral" },
  not_known: { label: "Not known", intent: "warning" },
};

export interface ChangeWhoDrawerProps {
  change: InventoryChange | null;
  account: string;
  from: InventoryScan;
  to: InventoryScan;
  onClose: () => void;
}

export function ChangeWhoDrawer({ change, account, from, to, onClose }: ChangeWhoDrawerProps) {
  const key = change ? changeWhoPath(change.id, account, from.id, to.id) : null;
  const who = useSWR<ChangeWhoResponse, Error>(key, fetchChangeWho, SWR_OPTS);

  return (
    <Drawer
      open={change !== null}
      onClose={onClose}
      title="Who changed this?"
      width="lg"
      footer={
        <Button variant="secondary" size="sm" onClick={onClose}>
          Close
        </Button>
      }
    >
      {change && (
        <VStack gap="md">
          <div className="min-w-0 border-b border-[var(--border-subtle)] pb-3">
            <p className="break-words text-[var(--text-sm)] font-medium text-[var(--fg)]">{change.name}</p>
            <p className="break-words text-[var(--text-xs)] text-[var(--fg-muted)]">
              {change.type} · {change.region || "Not reported"}
            </p>
            <p className="mt-1 text-[var(--text-xs)] text-[var(--fg-muted)]">
              <DateTime value={from.at} /> to <DateTime value={to.at} />
            </p>
          </div>

          {who.isLoading ? (
            <VStack gap="sm" aria-busy="true" aria-label="Checking recorded actions">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
            </VStack>
          ) : isDeniedError(who.error) ? (
            <ErrorState
              variant="denied"
              density="inline"
              title="You do not have access to recorded actions"
              description="Your account is not allowed to see who changed this asset. Ask an administrator if you need it."
            />
          ) : who.error instanceof NotImplementedError ? (
            <ErrorState
              density="inline"
              title="This change could not be found"
              description="This asset or scan pair is not recorded for this account. This does not mean nobody changed it."
            />
          ) : who.error ? (
            <ErrorState
              density="inline"
              title="We could not check who changed this"
              description="The request did not complete, so this does not mean nobody changed it."
              detail={who.error.message}
              action={
                <Button variant="secondary" size="sm" onClick={() => void who.mutate()}>
                  Try again
                </Button>
              }
            />
          ) : who.data ? (
            <ChangeWhoBody data={who.data} />
          ) : null}
        </VStack>
      )}
    </Drawer>
  );
}

function ChangeWhoBody({ data }: { data: ChangeWhoResponse }) {
  const badge = STATE_BADGE[data.state];
  return (
    <VStack gap="md">
      <VStack gap="xs">
        <HStack gap="xs" align="center" wrap>
          <Badge size="xs" intent={badge.intent}>
            {badge.label}
          </Badge>
        </HStack>
        <p className="break-words text-[var(--text-sm)] text-[var(--fg)]">{changeWhoSummaryText(data)}</p>
      </VStack>

      {data.state === "found" && !data.periodComplete && (
        <div
          role="status"
          className="rounded-[var(--radius-panel)] border border-[var(--status-warning)]/40 bg-[var(--status-warning)]/10 p-3 text-[var(--text-xs)] text-[var(--fg)]"
        >
          <p className="break-words">
            {CHANGE_WHO_PARTIAL_PERIOD_PREFIX} {changeWhoReasonText(data.reason, data.sourceReason)}
          </p>
        </div>
      )}

      {data.truncated && (
        <p role="status" className="text-[var(--text-xs)] text-[var(--fg-muted)]">
          {CHANGE_WHO_TRUNCATED_TEXT}
        </p>
      )}

      {data.events.length > 0 && (
        <VStack gap="sm">
          <h3 className="text-[var(--text-xs)] font-semibold uppercase tracking-wide text-[var(--fg-subtle)]">
            Recorded actions (newest first)
          </h3>
          <ol className="space-y-3" aria-label="Recorded actions, newest first">
            {data.events.map((ev, index) => (
              <EventItem key={`${ev.time}-${ev.eventName}-${index}`} event={ev} />
            ))}
          </ol>
        </VStack>
      )}
    </VStack>
  );
}

function EventItem({ event }: { event: ChangeWhoEvent }) {
  return (
    <li className="rounded-[var(--radius-panel)] border border-[var(--border-subtle)] bg-[var(--surface-base)] p-3">
      <dl className="grid gap-2 text-[var(--text-xs)] sm:grid-cols-2">
        <Field label="Time">
          <DateTime value={event.time} variant="both" />
        </Field>
        <Field label="Action">
          <span className="font-medium text-[var(--fg)]">{event.eventName || "Not recorded"}</span>
        </Field>
        <Field label="Who" full>
          <span className="break-all">{event.who || "Not recorded"}</span>
        </Field>
        <Field label="Source address">
          <span className="break-all tabular-nums">{event.sourceIp || "Not recorded"}</span>
        </Field>
        <Field label="Program">
          <span className="break-words">{event.userAgent || "Not recorded"}</span>
        </Field>
        {event.errorCode && (
          <Field label="Error code" full>
            <span className="break-all font-mono text-[var(--status-warning)]">{event.errorCode}</span>
          </Field>
        )}
      </dl>
    </li>
  );
}

function Field({ label, children, full = false }: { label: string; children: React.ReactNode; full?: boolean }) {
  return (
    <div className={full ? "min-w-0 sm:col-span-2" : "min-w-0"}>
      <dt className="text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]">{label}</dt>
      <dd className="break-words text-[var(--fg)]">{children}</dd>
    </div>
  );
}
