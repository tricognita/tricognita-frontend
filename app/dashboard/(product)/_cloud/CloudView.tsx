"use client";

import * as React from "react";
import useSWR from "swr";
import { AuthorizingState, Button, DateTime, ErrorState, NotAuthorizedState, PageHeader, Skeleton, VStack } from "@/lib/ui";
import { isAbortError, isDeniedError } from "@/lib/api/client";
import type { ViewCoverage } from "@/lib/api/cloud-views";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";

/** The frame of a read-only cloud page: who may see it, loading, refusal, failure and a stale answer. */
export function CloudView<T>({ title, description, path, fetcher, children }: {
  title: string;
  description: string;
  path: string;
  fetcher: (path: string) => Promise<T>;
  children: (data: T, reload: () => void) => React.ReactNode;
}) {
  const { role, isLoading } = useSession();
  const allowed = canDo(role, "viewFindings");
  const view = useSWR<T, Error>(allowed ? path : null, fetcher, { revalidateOnFocus: false, shouldRetryOnError: false });
  const reload = () => void view.mutate().catch(() => {});
  const error = view.error && !isAbortError(view.error) ? view.error : null;
  const subject = title.charAt(0).toLowerCase() + title.slice(1);

  if (isLoading) return <AuthorizingState />;
  return (
    <VStack gap="lg">
      <PageHeader title={title} description={description} actions={allowed && view.data !== undefined && <Button variant="ghost" size="sm" onClick={reload}>Refresh</Button>} />
      {!allowed ? (
        <NotAuthorizedState subject={subject} askWho="an administrator" />
      ) : isDeniedError(error) ? (
        <ErrorState title="You do not have access to this page" description="Your account is not allowed to see this. Ask an administrator if you need it." />
      ) : view.data !== undefined ? (
        <>
          {error && (
            <p role="alert" className="break-words text-[var(--text-xs)] text-[var(--fg)]">
              This could not be updated, so it may be out of date. {error.message}
            </p>
          )}
          {children(view.data, reload)}
        </>
      ) : error ? (
        <ErrorState
          title="We could not load this page"
          description="The request did not complete, so this is not an all-clear. Nothing in your cloud changed."
          detail={error.message}
          action={<Button variant="secondary" size="sm" onClick={reload}>Try again</Button>}
        />
      ) : (
        <CloudLoading />
      )}
    </VStack>
  );
}

export function CloudLoading() {
  return (
    <VStack gap="sm" aria-busy="true" aria-label="Loading">
      {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
    </VStack>
  );
}

/** What stands behind the numbers on the page. */
export function CoverageNote({ c, checked, children }: { c: ViewCoverage; checked: string; children?: React.ReactNode }) {
  return (
    <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
      {c.accountsTotal > 0 && `${checked} ${c.accountsAssessed === c.accountsTotal ? "were" : "were only"} fully checked in ${c.accountsAssessed} of ${c.accountsTotal} ${c.accountsTotal === 1 ? "account" : "accounts"}. `}
      {c.asOf && <>The oldest scan used here finished <DateTime value={c.asOf} variant="relative" />. </>}
      {c.excepted > 0 && `${c.excepted} more with an approved exception ${c.excepted === 1 ? "is" : "are"} not listed. `}
      {c.truncated && "Only the first results are listed here; Findings has them all. "}
      {children}
    </p>
  );
}

export function CloudError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <ErrorState
      title="This page could not be shown"
      description="Nothing in your cloud changed. Try again, and send us the reference below if it persists."
      detail={error.digest ? `Reference ${error.digest}` : undefined}
      action={<Button variant="secondary" size="sm" onClick={reset}>Try again</Button>}
    />
  );
}
