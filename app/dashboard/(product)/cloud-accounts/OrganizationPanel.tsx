"use client";

import * as React from "react";
import useSWR from "swr";
import { Button, ErrorState, Skeleton, VStack } from "@/lib/ui";
import { isDeniedError, mfaNeeded, ApiError } from "@/lib/api/client";
import { connectOrgAccounts, fetchOrganization, type Organization, type OrgResult } from "@/lib/api/organization";
import { OrganizationView } from "@/lib/product/OrganizationView";

/** The organization of one connected AWS account, read only when an administrator opens it. */
export function OrganizationPanel({ credentialId, onChanged }: { credentialId: string; onChanged: () => void }) {
  const [open, setOpen] = React.useState(false);
  return (
    <VStack gap="sm" align="start">
      <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Hide organization" : "Organization accounts"}
      </Button>
      {open && <OrganizationBody credentialId={credentialId} onChanged={onChanged} />}
    </VStack>
  );
}

function OrganizationBody({ credentialId, onChanged }: { credentialId: string; onChanged: () => void }) {
  const query = useSWR<Organization, Error>(["aws-organization", credentialId], () => fetchOrganization(credentialId), {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  const [selected, setSelected] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [results, setResults] = React.useState<OrgResult[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  async function connect() {
    setBusy(true);
    setResults(null);
    setError(null);
    try {
      setResults(await connectOrgAccounts(credentialId, selected));
      setSelected([]);
    } catch (e) {
      setError(
        `${e instanceof Error ? e.message : String(e)} The result is not confirmed. Check the account list; connecting the same accounts again is safe.`,
      );
    } finally {
      setBusy(false);
      void query.mutate();
      onChanged();
    }
  }

  if (query.isLoading) return <Skeleton className="h-24 w-full" />;
  if (query.error instanceof ApiError && query.error.code === "mfa_required") {
    return <ErrorState variant="denied" title="A second factor is needed" description={mfaNeeded("see the organization")} />;
  }
  if (isDeniedError(query.error)) {
    return <ErrorState variant="denied" title="You do not have access to the organization" description="Only an administrator can see it." />;
  }
  if (!query.data) {
    return (
      <ErrorState
        title="We could not load the organization"
        description="The request did not complete, so the member accounts are unknown."
        detail={query.error?.message}
        action={<Button variant="secondary" size="sm" onClick={() => void query.mutate()}>Try again</Button>}
      />
    );
  }
  return (
    <div className="w-full">
      <OrganizationView
        organization={query.data}
        selected={selected}
        busy={busy}
        results={results}
        error={error}
        onToggle={(id) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))}
        onConnect={() => void connect()}
      />
    </div>
  );
}
