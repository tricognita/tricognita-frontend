"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import { AuthorizingState, Button, ErrorState, NotAuthorizedState, PageHeader, Skeleton, VStack } from "@/lib/ui";
import { isDeniedError } from "@/lib/api/client";
import { aiAssetsPath, fetchAiInventory, type AiInventory } from "@/lib/api/ai-assets";
import { AiInventoryView } from "@/lib/product/AiInventoryView";
import { useCloudAccounts } from "@/lib/data";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";

const INPUT = "rounded-[var(--radius-tight)] border border-[var(--border)] bg-transparent px-2 py-1 text-[var(--text-xs)]";
const DESCRIPTION = "Bedrock, SageMaker and AgentCore resources recorded by scans of your AWS accounts. Names and links only.";

export function AiAssetsScreen() {
  const { role, isLoading } = useSession();
  if (isLoading) return <AuthorizingState />;
  if (!canDo(role, "viewCloudResources")) {
    return (
      <VStack gap="lg">
        <PageHeader title="AI assets" description={DESCRIPTION} />
        <NotAuthorizedState subject="AI assets" askWho="an administrator" />
      </VStack>
    );
  }
  return <AiAssetsList />;
}

function AiAssetsList() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const account = params.get("account") ?? "";
  const region = params.get("region") ?? "";

  // Two changes can happen before the URL updates: build each on the last.
  const latest = React.useRef(params.toString());
  React.useEffect(() => {
    latest.current = params.toString();
  }, [params]);
  const set = (key: string, value: string) => {
    const next = new URLSearchParams(latest.current);
    if (value) next.set(key, value);
    else next.delete(key);
    latest.current = next.toString();
    router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
  };

  const names = useCloudAccounts();
  const list = useSWR<AiInventory, Error>(aiAssetsPath(account), fetchAiInventory, { revalidateOnFocus: false, shouldRetryOnError: false });
  const regions = list.data?.regions.map((r) => r.region) ?? [];
  const nameOf = (id: string, ref: string) => names.data?.find((a) => a.id === id)?.alias || ref || "AWS account";

  return (
    <VStack gap="lg">
      <PageHeader
        title="AI assets"
        description={DESCRIPTION}
        actions={list.data ? <Button variant="ghost" size="sm" onClick={() => void list.mutate()}>Refresh</Button> : undefined}
      />

      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Account" value={account} onChange={(e) => set("account", e.target.value)} className={INPUT}>
          <option value="">All accounts</option>
          {(names.data ?? []).map((a) => (
            <option key={a.id} value={a.id}>{a.alias} · {a.accountIdMasked}</option>
          ))}
          {account && !names.data?.some((a) => a.id === account) && <option value={account}>Selected account</option>}
        </select>
        <select aria-label="Region" value={region} onChange={(e) => set("region", e.target.value)} className={INPUT}>
          <option value="">All regions</option>
          {regions.map((r) => (
            <option key={r} value={r}>{r}</option>
          ))}
          {region && !regions.includes(region) && <option value={region}>{region}</option>}
        </select>
      </div>

      {list.isLoading ? (
        <VStack gap="sm" aria-busy="true" aria-label="Loading AI assets">
          {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-12 w-full" />)}
        </VStack>
      ) : isDeniedError(list.error) ? (
        <ErrorState title="You do not have access to AI assets" description="Your account is not allowed to see this. Ask an administrator if you need it." />
      ) : !list.data ? (
        <ErrorState
          title="We could not load your AI assets"
          description="The request did not complete, so this is not an empty list. Nothing in your cloud changed."
          detail={list.error?.message}
          action={<Button variant="secondary" size="sm" onClick={() => void list.mutate()}>Try again</Button>}
        />
      ) : (
        <>
          <AiInventoryView inventory={list.data} region={region} accountName={nameOf} />
          {list.error && (
            <p role="alert" className="break-words text-[var(--text-xs)] text-[var(--fg)]">
              The list could not be updated, so it may be out of date. {list.error.message}
            </p>
          )}
        </>
      )}
    </VStack>
  );
}
