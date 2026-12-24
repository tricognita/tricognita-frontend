"use client";

import useSWR from "swr";
import { Button, EmptyState, ErrorState, Section, Skeleton, Table, TBody, TD, TH, THead, TR, UnavailableState } from "@/lib/ui";
import { isAbortError } from "@/lib/api/client";
import { fetchFrameworkScores, scoreLabel } from "@/lib/api/compliance";
import { isFixtureData, isNotImplemented } from "@/lib/data";

/** Framework scores from the latest scans, always next to how much was not assessed. */
export function FrameworkScores() {
  const scores = useSWR(isFixtureData ? null : "compliance:scores", fetchFrameworkScores, { revalidateOnFocus: false, shouldRetryOnError: false });
  if (isFixtureData) return null; // demo data has no scores
  const rows = scores.data ?? [];
  const error = isAbortError(scores.error) ? undefined : scores.error; // the session ended: not a failure

  return (
    <Section
      title="Frameworks"
      description="The share of passing results among the check results that were decided in your latest scans. A framework maps to the checks Tricognita runs, not to every requirement in it, so a score is not a certification."
    >
      {error && isNotImplemented(error) ? (
        <UnavailableState willShow="Your score for each compliance framework." />
      ) : error ? (
        <ErrorState
          title="We could not load your framework scores"
          description="No score is shown in its place."
          detail={error instanceof Error ? error.message : undefined}
          action={
            <Button variant="secondary" size="sm" onClick={() => void scores.mutate()}>
              Try again
            </Button>
          }
        />
      ) : !scores.data ? (
        <Skeleton className="h-24 w-full" />
      ) : rows.length === 0 ? (
        <EmptyState variant="bordered" title="No scores yet" description="Scores appear when the first scan has finished." />
      ) : (
        <Table density="compact">
          <THead>
            <TR>
              <TH>Framework</TH>
              <TH>Score</TH>
              <TH>Passing</TH>
              <TH>Failing</TH>
              <TH>Not assessed</TH>
              <TH>As of</TH>
            </TR>
          </THead>
          <TBody>
            {rows.map((s) => (
              <TR key={s.framework}>
                <TD>{s.framework}</TD>
                <TD>{scoreLabel(s)}</TD>
                <TD>{s.passing}</TD>
                <TD>{s.failing}</TD>
                <TD>{s.notAssessed}</TD>
                <TD>{new Date(s.asOf).toLocaleString()}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      )}
    </Section>
  );
}
