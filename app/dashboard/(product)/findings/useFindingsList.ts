"use client";

import * as React from "react";
import { fetchFindingsPage, type ApiFinding, type FindingCounts, type FindingsQuery } from "@/lib/api/current-findings";

/** Cursor-paged findings: the first page for a filter key, then "load more" appends the next page. Errors never become an empty list. */
export interface FindingsList {
  items: ApiFinding[];
  counts: FindingCounts | null;
  asOf: string | null;
  hasMore: boolean;
  isLoading: boolean;
  isLoadingMore: boolean;
  error: Error | null;
  loadMoreError: Error | null;
  loadMore: () => void;
  refresh: () => void;
}

export function useFindingsList(query: FindingsQuery, key: string): FindingsList {
  const [items, setItems] = React.useState<ApiFinding[]>([]);
  const [counts, setCounts] = React.useState<FindingCounts | null>(null);
  const [asOf, setAsOf] = React.useState<string | null>(null);
  const [cursor, setCursor] = React.useState<string | null>(null);
  const [isLoading, setLoading] = React.useState(true);
  const [isLoadingMore, setLoadingMore] = React.useState(false);
  const [error, setError] = React.useState<Error | null>(null);
  const [loadMoreError, setLoadMoreError] = React.useState<Error | null>(null);
  const [nonce, setNonce] = React.useState(0);
  const queryRef = React.useRef(query);
  React.useEffect(() => {
    queryRef.current = query;
  });

  // One number per first-page load. A "load more" answer that arrives after the filters changed or a refresh is dropped.
  const generation = React.useRef(0);
  const moreInFlight = React.useRef(false);

  React.useEffect(() => {
    let live = true;
    generation.current++;
    moreInFlight.current = false;
    setLoadingMore(false);
    setCursor(null);
    setLoading(true);
    setError(null);
    setLoadMoreError(null);
    fetchFindingsPage(queryRef.current)
      .then((p) => {
        if (!live) return;
        setItems(p.findings);
        setCounts(p.counts);
        setAsOf(p.basis?.asOf ?? null);
        setCursor(p.nextCursor);
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (!live) return;
        setItems([]);
        setCounts(null);
        setAsOf(null);
        setError(e instanceof Error ? e : new Error(String(e)));
        setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [key, nonce]);

  const loadMore = React.useCallback(() => {
    if (!cursor || moreInFlight.current) return;
    const mine = generation.current;
    moreInFlight.current = true;
    setLoadingMore(true);
    setLoadMoreError(null);
    fetchFindingsPage({ ...queryRef.current, cursor })
      .then((p) => {
        if (mine !== generation.current) return;
        setItems((prev) => [...prev, ...p.findings]);
        setCounts(p.counts);
        setCursor(p.nextCursor);
      })
      .catch((e: unknown) => {
        if (mine === generation.current) setLoadMoreError(e instanceof Error ? e : new Error(String(e)));
      })
      .finally(() => {
        if (mine !== generation.current) return;
        moreInFlight.current = false;
        setLoadingMore(false);
      });
  }, [cursor]);

  return { items, counts, asOf, hasMore: cursor !== null, isLoading, isLoadingMore, error, loadMoreError, loadMore, refresh: () => setNonce((n) => n + 1) };
}
