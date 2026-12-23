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

  React.useEffect(() => {
    let live = true;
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
        setCursor(null);
        setError(e instanceof Error ? e : new Error(String(e)));
        setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [key, nonce]);

  const loadMore = React.useCallback(() => {
    if (!cursor || isLoadingMore) return;
    setLoadingMore(true);
    setLoadMoreError(null);
    fetchFindingsPage({ ...queryRef.current, cursor })
      .then((p) => {
        setItems((prev) => [...prev, ...p.findings]);
        setCounts(p.counts);
        setCursor(p.nextCursor);
      })
      .catch((e: unknown) => setLoadMoreError(e instanceof Error ? e : new Error(String(e))))
      .finally(() => setLoadingMore(false));
  }, [cursor, isLoadingMore]);

  return { items, counts, asOf, hasMore: cursor !== null, isLoading, isLoadingMore, error, loadMoreError, loadMore, refresh: () => setNonce((n) => n + 1) };
}
