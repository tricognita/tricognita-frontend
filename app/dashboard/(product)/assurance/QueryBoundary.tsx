"use client";

import * as React from "react";
import { Button, ErrorState, Skeleton, UnavailableState } from "@/lib/ui";
import type { Query } from "@/lib/data";
import { isDeniedError } from "@/lib/api/client";

/**
 * QueryBoundary — the four states every assurance section owes the reader.
 *
 * unavailable ≠ error ≠ empty. "No drift" is good news; "we could not load
 * drift" is not; "drift is not switched on yet" is neither. Collapsing them
 * would let the screen imply a clean record it cannot prove.
 */
export function QueryBoundary<T>({
  query,
  unavailableMessage,
  skeleton,
  children,
}: {
  query: Query<T>;
  unavailableMessage: string;
  skeleton?: React.ReactNode;
  children: (data: T) => React.ReactNode;
}) {
  const fallback = skeleton ?? <SkeletonRows />;
  if (query.unavailable) return <UnavailableState willShow={unavailableMessage} />;
  if (query.isLoading) return <>{fallback}</>;
  if (query.error && isDeniedError(query.error)) {
    // 401/403 from the API: a statement about this role. Never the same words as an outage.
    return (
      <ErrorState
        variant="denied"
        title="You do not have access to this"
        description="Your role is not permitted to read this. Ask an administrator if you need it."
      />
    );
  }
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
  if (query.data === undefined) return <>{fallback}</>;
  return <>{children(query.data)}</>;
}

export function SkeletonRows({ count = 3, height = "h-16" }: { count?: number; height?: string }) {
  return (
    <div className="flex flex-col gap-2">
      {Array.from({ length: count }).map((_, i) => (
        <Skeleton key={i} className={`${height} w-full`} />
      ))}
    </div>
  );
}
