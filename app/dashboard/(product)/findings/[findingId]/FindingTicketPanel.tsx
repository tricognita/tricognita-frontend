"use client";

import * as React from "react";
import { QueryBoundary } from "@/app/dashboard/(product)/admin/QueryBoundary";
import { isAbortError } from "@/lib/api/client";
import { fetchFindingTicket, type FindingTicketResponse } from "@/lib/api/finding-ticket";
import type { Query } from "@/lib/data/hooks";
import { isNotImplemented } from "@/lib/data/types";
import { FindingTicketList } from "@/lib/product/FindingTicket";
import { Card, Section, Skeleton } from "@/lib/ui";

/**
 * Finding detail "Ticket" section: reads GET /api/findings/{id}/ticket and renders
 * loading, unavailable, denied, error, empty and linked-ticket states separately.
 */
export function FindingTicketPanel({ findingId }: { findingId: string }) {
  const [data, setData] = React.useState<FindingTicketResponse | undefined>(undefined);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<Error | undefined>(undefined);
  const [unavailable, setUnavailable] = React.useState(false);
  const [nonce, setNonce] = React.useState(0);

  const refresh = React.useCallback(() => {
    setNonce((n) => n + 1);
  }, []);

  React.useEffect(() => {
    const controller = new AbortController();
    let live = true;
    setIsLoading(true);
    setError(undefined);
    setUnavailable(false);
    setData(undefined);

    fetchFindingTicket(findingId, { signal: controller.signal })
      .then((res) => {
        if (!live) return;
        setData(res);
        setIsLoading(false);
      })
      .catch((err: unknown) => {
        if (!live || isAbortError(err)) return;
        if (isNotImplemented(err)) {
          setUnavailable(true);
        } else {
          setError(err instanceof Error ? err : new Error(String(err)));
        }
        setIsLoading(false);
      });

    return () => {
      live = false;
      controller.abort();
    };
  }, [findingId, nonce]);

  const query: Query<FindingTicketResponse> = {
    data,
    isLoading,
    error,
    unavailable,
    refresh,
  };

  return (
    <Section eyebrow="Linked tickets" title="Ticket">
      <Card>
        <QueryBoundary
          query={query}
          unavailableMessage="Linked ticket status for this finding is not available yet."
          skeleton={<Skeleton className="h-20 w-full" />}
        >
          {(ticketData) => <FindingTicketList data={ticketData} />}
        </QueryBoundary>
      </Card>
    </Section>
  );
}
