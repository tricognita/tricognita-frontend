"use client";

import {
  safeHttpsTicketLink,
  ticketFixedCommentLabel,
  ticketMismatchNotice,
  ticketReasonLabel,
  ticketServiceLabel,
  ticketStatusGroupLabel,
  type FindingTicketItem,
  type FindingTicketResponse,
} from "@/lib/api/finding-ticket";
import { DateTime, VStack } from "@/lib/ui";

/**
 * Pure presentation components for linked Jira / ServiceNow tickets on a finding.
 *
 * Every value from the ticket system is rendered strictly as plain text (never HTML).
 * Ticket status and group use neutral typography only so they never look like the
 * finding's own status badge.
 */

const FIELD_LABEL = "text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]";
const FIELD_VALUE = "text-[var(--text-sm)] text-[var(--fg)] break-words";

function TicketKey({ ticket }: { ticket: FindingTicketItem }) {
  const displayKey = ticket.key.trim() || ticket.externalId.trim() || "Unknown key";
  const href = safeHttpsTicketLink(ticket.link);
  if (!href) {
    return <span className="font-mono text-[var(--text-sm)] font-medium text-[var(--fg)] break-all">{displayKey}</span>;
  }
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="font-mono text-[var(--text-sm)] font-medium text-[var(--fg)] underline underline-offset-2 break-all rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]"
    >
      {displayKey}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

function TicketEntry({ ticket }: { ticket: FindingTicketItem }) {
  const notice = ticketMismatchNotice(ticket);
  const service = ticketServiceLabel(ticket.routeType);
  const unknown = ticket.state !== "ok";
  const groupLabel = ticketStatusGroupLabel(ticket.statusGroup);
  const groupText =
    unknown && groupLabel !== "Not known" && ticket.lastGoodReadAt
      ? `${groupLabel} (from last good read)`
      : groupLabel;
  const fixedComment = ticketFixedCommentLabel(ticket.fixedCommentStatus);

  return (
    <div className="rounded-[var(--radius-panel)] border border-[var(--border-default)] bg-[var(--surface-base)] p-3">
      <VStack gap="sm">
        <div className="flex flex-wrap items-baseline justify-between gap-2 min-w-0">
          <TicketKey ticket={ticket} />
          <span className="text-[var(--text-xs)] text-[var(--fg-muted)] break-words">{service}</span>
        </div>

        {notice && (
          <p
            role="note"
            className="border-l-2 border-l-[var(--fg)] bg-[var(--surface-canvas)] px-3 py-2 text-[var(--text-xs)] text-[var(--fg)] break-words"
          >
            {notice}
          </p>
        )}

        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="min-w-0">
            <dt className={FIELD_LABEL}>Ticket status</dt>
            <dd className={FIELD_VALUE}>
              {unknown ? "Not known" : ticket.status.trim() || "Not given"}
              {unknown && (
                <span className="block text-[var(--text-xs)] text-[var(--fg-muted)] break-words">
                  {ticketReasonLabel(ticket.reason)}
                </span>
              )}
            </dd>
          </div>

          <div className="min-w-0">
            <dt className={FIELD_LABEL}>Group</dt>
            <dd className={FIELD_VALUE}>{groupText}</dd>
          </div>

          <div className="min-w-0">
            <dt className={FIELD_LABEL}>Last read</dt>
            <dd className={FIELD_VALUE}>
              <DateTime value={ticket.lastReadAt} variant="both" fallback="Not read yet" />
            </dd>
          </div>

          {unknown && (
            <div className="min-w-0">
              <dt className={FIELD_LABEL}>Last good read</dt>
              <dd className={FIELD_VALUE}>
                <DateTime value={ticket.lastGoodReadAt} variant="both" fallback="None yet" />
              </dd>
            </div>
          )}

          <div className="min-w-0 sm:col-span-2">
            <dt className={FIELD_LABEL}>Fixed comment</dt>
            <dd className={FIELD_VALUE}>
              {fixedComment}
              {ticket.fixedCommentAt && (
                <span className="text-[var(--fg-muted)]">
                  {" · "}
                  <DateTime value={ticket.fixedCommentAt} variant="absolute" />
                </span>
              )}
            </dd>
          </div>
        </dl>
      </VStack>
    </div>
  );
}

export function FindingTicketList({ data }: { data: FindingTicketResponse }) {
  if (data.state === "none" || data.tickets.length === 0) {
    return (
      <p className="text-[var(--text-sm)] text-[var(--fg-muted)]">
        No ticket is linked to this finding.
      </p>
    );
  }
  return (
    <ul className="space-y-3" aria-label="Linked tickets">
      {data.tickets.map((ticket, index) => (
        <li key={`${ticket.routeId}:${ticket.externalId || ticket.key || index}`} className="min-w-0">
          <TicketEntry ticket={ticket} />
        </li>
      ))}
    </ul>
  );
}
