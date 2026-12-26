"use client";

import useSWR from "swr";
import { AuthorizingState, Button, Card, ErrorState, PageHeader, VStack } from "@/lib/ui";
import { isAbortError, isDeniedError } from "@/lib/api/client";
import { PLAN_PATH, fetchPlan, planName, statusName, limitText, type PlanUse, type PlanView } from "@/lib/api/plan";
import { useSession } from "@/lib/use-session";
import { CloudLoading } from "../../_cloud/CloudView";

/** Every signed-in role may read this; the API decides for custom roles. There is no payment here. */
export function PlanScreen() {
  const { isLoading, isAuthenticated } = useSession();
  const view = useSWR<PlanView, Error>(isAuthenticated ? PLAN_PATH : null, fetchPlan, { revalidateOnFocus: false, shouldRetryOnError: false });
  if (isLoading) return <AuthorizingState />;
  const error = view.error && !isAbortError(view.error) ? view.error : null;
  return (
    <VStack gap="lg">
      <PageHeader title="Plan and usage" description="The plan your organisation is on and how much of it is in use." />
      {!isAuthenticated ? (
        <ErrorState title="Sign in to see your plan" description="Your session could not be confirmed." />
      ) : isDeniedError(error) ? (
        <ErrorState title="You do not have access to the plan" description="Your account is not allowed to see this. Ask an administrator if you need it." />
      ) : error ? (
        <ErrorState title="We could not load your plan" description="Your plan has not changed; it just cannot be shown right now." detail={error.message}
          action={<Button variant="secondary" size="sm" onClick={() => void view.mutate().catch(() => {})}>Try again</Button>} />
      ) : view.data ? (
        <Details p={view.data} />
      ) : (
        <CloudLoading />
      )}
    </VStack>
  );
}

function Details({ p }: { p: PlanView }) {
  const uses: Array<[string, PlanUse]> = [["Team members", p.members], ["Cloud accounts", p.accounts]];
  return (
    <>
      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Fact label="Plan" value={planName(p.plan)} note={`Status: ${statusName(p.status)}`} />
        {uses.map(([label, u]) => <Fact key={label} label={label} value={String(u.used)} note={limitText(u, p.enforced)} />)}
        <Fact label="Scans started this month" value={String(p.scansThisMonth)} note="Counted from the first day of the month." />
      </dl>
      <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
        Team members include people who were invited but have not signed in yet. To change your plan, contact{" "}
        <a className="underline" href="mailto:support@tricognita.com">support@tricognita.com</a>.
      </p>
    </>
  );
}

function Fact({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <Card density="compact" className="h-full">
      <dt className="text-[var(--text-xs)] text-[var(--fg-muted)]">{label}</dt>
      <dd className="text-[var(--text-lg)] font-medium text-[var(--fg)]">{value}</dd>
      <dd className="text-[var(--text-xs)] text-[var(--fg-muted)]">{note}</dd>
    </Card>
  );
}
