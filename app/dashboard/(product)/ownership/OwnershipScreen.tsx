"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import { AuthorizingState, Badge, Button, Card, DataTable, DateTime, EmptyState, ErrorState, HStack, NotAuthorizedState, PageHeader, Skeleton, VStack } from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { isDeniedError } from "@/lib/api/client";
import { fetchAssignees, type Assignee } from "@/lib/api/finding-ownership";
import { RULES_PATH, changeRuleOwner, createRule, deleteRule, fetchRules, ruleErrorText, ruleTargetText, type OwnershipRule } from "@/lib/api/ownership-rules";
import { useCloudAccounts } from "@/lib/data";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";

const FIELD = "w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-[var(--text-sm)] text-[var(--fg)]";
const LABEL = "text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]";
const DESCRIPTION = "Say who owns which resources. New and existing findings on them are assigned to that person, unless someone is chosen on the finding itself.";

export function OwnershipScreen() {
  const { role, isLoading } = useSession();
  if (isLoading) return <AuthorizingState />;
  if (!canDo(role, "viewCloudResources")) {
    return (
      <VStack gap="lg">
        <PageHeader title="Ownership" description={DESCRIPTION} />
        <NotAuthorizedState subject="ownership rules" askWho="an administrator" />
      </VStack>
    );
  }
  return <Rules mayChange={canDo(role, "manageExceptions")} />;
}

function Rules({ mayChange }: { mayChange: boolean }) {
  const rules = useSWR<OwnershipRule[], Error>(RULES_PATH, fetchRules, { revalidateOnFocus: false, shouldRetryOnError: false });
  const people = useSWR<Assignee[], Error>(mayChange ? "ownership-people" : null, fetchAssignees, { revalidateOnFocus: false, shouldRetryOnError: false });
  const accounts = useCloudAccounts();
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState<{ text: string; failed: boolean } | null>(null);
  const inFlight = React.useRef(false);
  const accountName = (id: string) => accounts.data?.find((a) => a.id === id)?.alias || "a cloud account";

  /** Runs one change at a time and reloads the list, so the page shows what the server has. */
  async function run(change: () => Promise<unknown>, done: string): Promise<boolean> {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    setMessage(null);
    try {
      await change();
      setMessage({ text: done, failed: false });
      return true;
    } catch (e) {
      setMessage({ text: ruleErrorText(e), failed: true });
      return false;
    } finally {
      await rules.mutate().catch(() => undefined);
      inFlight.current = false;
      setBusy(false);
    }
  }

  const columns: Column<OwnershipRule>[] = [
    { id: "target", header: "Covers", mobile: "title", cell: (r) => <span id={`rule-${r.id}`} className="break-words text-[var(--text-sm)] font-medium">{ruleTargetText(r, accountName)}</span> },
    {
      id: "owner",
      header: "Owner",
      mobile: "status",
      cell: (r) => (
        <VStack gap="xs">
          {r.owner ? <span>{r.owner.name || "Unnamed user"}</span> : <Badge size="xs" intent="warning">No longer active: findings are unassigned</Badge>}
          {mayChange && (
            <select
              aria-label={`Change the owner of: ${ruleTargetText(r, accountName)}`}
              className={FIELD}
              value=""
              disabled={busy || !people.data}
              onChange={(e) => {
                const next = e.target.value;
                if (next) void run(() => changeRuleOwner(r.id, next), "Owner changed.");
              }}
            >
              <option value="">Change owner…</option>
              {(people.data ?? []).filter((p) => p.id !== r.owner?.id).map((p) => <option key={p.id} value={p.id}>{p.name || "Unnamed user"}</option>)}
            </select>
          )}
        </VStack>
      ),
    },
    { id: "created", header: "Added", mobile: "supporting", cell: (r) => <DateTime value={r.created_at} variant="relative" /> },
    ...(mayChange
      ? [{
          id: "remove",
          header: "",
          mobile: "supporting" as const,
          cell: (r: OwnershipRule) => (
            <Button size="sm" variant="ghost" disabled={busy} aria-label={`Remove: ${ruleTargetText(r, accountName)}`} onClick={() => void run(() => deleteRule(r.id), "Rule removed.")}>
              Remove
            </Button>
          ),
        }]
      : []),
  ];

  return (
    <VStack gap="lg">
      <PageHeader title="Ownership" description={DESCRIPTION} />
      <p className="text-[var(--text-sm)] text-[var(--fg-muted)]">
        When several rules cover a resource, the most specific one decides: a single asset first, then resource type, region and account. Rules by
        resource tag are not available, because scans do not read tags yet.
      </p>
      {mayChange && (
        <AddRule
          accounts={(accounts.data ?? []).map((a) => ({ id: a.id, name: a.alias || a.accountIdMasked }))}
          accountsFailed={!!accounts.error}
          people={people.data ?? null}
          peopleFailed={!!people.error}
          busy={busy}
          onAdd={(owner, target) => run(() => createRule(owner, target), "Rule added.")}
        />
      )}
      <p role={message?.failed ? "alert" : "status"} className={`text-[var(--text-sm)] ${message?.failed ? "text-[var(--intent-danger)]" : "text-[var(--fg-muted)]"}`}>
        {message?.text ?? ""}
      </p>
      {rules.isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : rules.error ? (
        isDeniedError(rules.error) ? (
          <NotAuthorizedState subject="ownership rules" askWho="an administrator" />
        ) : (
          <ErrorState title="Ownership rules could not be loaded" description={rules.error.message} action={<Button size="sm" variant="secondary" onClick={() => void rules.mutate()}>Try again</Button>} />
        )
      ) : !rules.data?.length ? (
        <EmptyState variant="bordered" title="No ownership rules" description="Findings without an owner of their own are shown as unassigned." />
      ) : (
        <DataTable caption="Ownership rules" rows={rules.data} columns={columns} getRowKey={(r) => r.id} />
      )}
    </VStack>
  );
}

function AddRule({ accounts, accountsFailed, people, peopleFailed, busy, onAdd }: {
  accounts: { id: string; name: string }[];
  accountsFailed: boolean;
  people: Assignee[] | null;
  peopleFailed: boolean;
  busy: boolean;
  onAdd: (owner: string, target: { account_id: string; resource_id: string; region: string; resource_type: string }) => Promise<boolean>;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const asset = params.get("asset") ?? ""; // from the Assets page: a rule for that one asset
  const [owner, setOwner] = React.useState("");
  const [account, setAccount] = React.useState("");
  const [region, setRegion] = React.useState("");
  const [type, setType] = React.useState("");
  const ready = owner !== "" && (asset || account || region.trim() || type.trim());

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!ready) return;
    const target = asset ? { account_id: "", resource_id: asset, region: "", resource_type: "" } : { account_id: account, resource_id: "", region, resource_type: type };
    if (!(await onAdd(owner, target))) return;
    setOwner("");
    setAccount("");
    setRegion("");
    setType("");
    if (asset) router.replace(pathname, { scroll: false });
  }

  return (
    <Card>
      <form onSubmit={(e) => void submit(e)} aria-label="Add an ownership rule">
        <VStack gap="sm">
          {asset ? (
            <HStack gap="sm" align="center">
              <span className="break-words text-[var(--text-sm)] text-[var(--fg)]">For one asset: {params.get("name") || "the asset you chose"}</span>
              <Button type="button" size="sm" variant="ghost" onClick={() => router.replace(pathname, { scroll: false })}>Cover more than this asset</Button>
            </HStack>
          ) : (
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="flex flex-col gap-1">
                <span className={LABEL}>Account</span>
                <select className={FIELD} value={account} disabled={busy} onChange={(e) => setAccount(e.target.value)}>
                  <option value="">Every account</option>
                  {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
                {accountsFailed && <span role="alert" className="text-[10px] text-[var(--intent-danger)]">The list of accounts could not be loaded.</span>}
              </label>
              <label className="flex flex-col gap-1">
                <span className={LABEL}>Region</span>
                <input className={FIELD} value={region} maxLength={64} placeholder="Every region" disabled={busy} onChange={(e) => setRegion(e.target.value)} />
              </label>
              <label className="flex flex-col gap-1">
                <span className={LABEL}>Resource type, as shown on Assets</span>
                <input className={FIELD} value={type} maxLength={200} placeholder="Every type" disabled={busy} onChange={(e) => setType(e.target.value)} />
              </label>
            </div>
          )}
          <label className="flex flex-col gap-1">
            <span className={LABEL}>Owner</span>
            <select className={FIELD} value={owner} disabled={busy || !people} onChange={(e) => setOwner(e.target.value)}>
              <option value="">Choose a person</option>
              {(people ?? []).map((p) => <option key={p.id} value={p.id}>{p.name || "Unnamed user"}</option>)}
            </select>
            {peopleFailed && <span role="alert" className="text-[10px] text-[var(--intent-danger)]">The list of people could not be loaded. Reload the page to try again.</span>}
          </label>
          <div>
            <Button type="submit" size="sm" variant="primary" loading={busy} disabled={busy || !ready}>Add rule</Button>
          </div>
        </VStack>
      </form>
    </Card>
  );
}
