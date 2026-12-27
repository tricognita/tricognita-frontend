"use client";

import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { AuthorizingState, Badge, Button, Card, DateTime, HStack, NotAuthorizedState, PageHeader, Section, Skeleton, VStack } from "@/lib/ui";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";
import { useRemediationOffers } from "@/lib/data";
import { fetchKillSwitches, fetchPolicies, planPolicyList } from "@/lib/api/remediation-governance";
import { describeWindow, editable, loadState, policyStatus } from "@/lib/api/adapters/remediation-governance";
import type { RemediationPolicyDTO } from "@/lib/api/dto/remediation-governance";
import { KillSwitchPanel } from "./KillSwitchPanel";
import { PolicyEditor } from "./PolicyEditor";

const OPTIONS = { revalidateOnFocus: false, shouldRetryOnError: false };
// Someone else may stop fixes while this page is open, so the switch is read again on focus and every 15 seconds.
const SWITCH_OPTIONS = { revalidateOnFocus: true, refreshInterval: 15_000 };
const TEXT = "text-[var(--text-xs)] text-[var(--fg)] break-words";
const MUTED = "text-[var(--text-xs)] text-[var(--fg-muted)] break-words";

const MODE_LABEL: Record<string, string> = {
  MANUAL: "Guidance only (Tricognita makes no change)",
  APPROVAL_BASED: "A person must approve",
  AUTONOMOUS: "Autonomous (no action qualifies yet, so a person must still approve)",
};

const scopeLabel = (p: RemediationPolicyDTO) =>
  [
    p.level === "tenant" ? "Whole organisation" : null,
    p.action ? `Action ${p.action}` : null,
    p.accountId ? `Account ${p.accountId}` : null,
    p.environment ? `Environment ${p.environment}` : null,
    p.resourceGroup ? `Resource group ${p.resourceGroup}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

function PolicyCard({ policy: p, mayEdit, onEdit }: { policy: RemediationPolicyDTO; mayEdit: boolean; onEdit: () => void }) {
  const status = policyStatus(p, new Date());
  return (
    <Card>
      <VStack gap="xs">
        <HStack gap="sm" justify="between" align="start" className="flex-wrap">
          <h3 className="min-w-0 text-[var(--text-sm)] font-medium text-[var(--fg)] break-all">{scopeLabel(p)}</h3>
          <Badge intent={status === "Active" ? "success" : "neutral"}>{status}</Badge>
        </HStack>
        <p className={TEXT}>{MODE_LABEL[p.mode] ?? p.mode}</p>
        <p className={TEXT}>
          {p.mode === "MANUAL" ? "No approvals apply." : `Approvers needed: ${Math.max(1, p.approvals)}. An approval lasts ${p.approvalTtlMinutes || 30} minutes.`}
        </p>
        <p className={TEXT}>
          {p.windows?.length ? `Changes only: ${p.windows.map(describeWindow).join("; ")}` : "No maintenance window."}
        </p>
        <p className={MUTED}>
          {p.expiresAt ? (
            <>
              Expires <DateTime value={p.expiresAt} variant="both" />.{" "}
            </>
          ) : (
            "No expiry. "
          )}
          <span className="break-all">
            {p.policyId} v{p.version}
            {p.createdBy ? ` by ${p.createdBy}` : ""}
          </span>
        </p>
        {(p.environment || p.resourceGroup) && (
          <p className={MUTED}>Environment and resource group rules are not available yet: where this one applies, fixes are guidance only.</p>
        )}
        {mayEdit &&
          (editable(p) ? (
            <HStack>
              <Button size="sm" variant="secondary" onClick={onEdit} aria-label={`New version of ${p.policyId}`}>
                New version
              </Button>
            </HStack>
          ) : (
            <p className={MUTED}>This policy cannot be edited on this page.</p>
          ))}
      </VStack>
    </Card>
  );
}

export function GovernanceScreen() {
  const { role, isLoading: sessionLoading } = useSession();
  const mayRead = planPolicyList(role).ok;
  const policiesQuery = useSWR(mayRead ? "remediation-policies" : null, fetchPolicies, OPTIONS);
  const switchesQuery = useSWR(mayRead ? "remediation-kill-switches" : null, fetchKillSwitches, SWITCH_OPTIONS);
  const offers = useRemediationOffers();
  const [editing, setEditing] = useState<{ base?: RemediationPolicyDTO; n: number } | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  if (sessionLoading) return <AuthorizingState />;
  const title = "Fix rules and kill switch";
  if (!mayRead) {
    return (
      <VStack gap="lg">
        <PageHeader title={title} />
        <NotAuthorizedState subject="remediation policies" askWho="an administrator" />
      </VStack>
    );
  }

  const policies = loadState(policiesQuery.data, policiesQuery.error);
  const switches = loadState(switchesQuery.data, switchesQuery.error);
  const mayEdit = canDo(role, "manageRemediationPolicy");
  const open = (base?: RemediationPolicyDTO) => {
    setSaved(null);
    setEditing({ base, n: (editing?.n ?? 0) + 1 });
  };

  return (
    <VStack gap="lg">
      <PageHeader title={title} description="How a fix may run in your cloud, and how to stop all fixes." />
      <Link href="/dashboard/remediation" className="text-[var(--text-xs)] underline underline-offset-2 text-[var(--fg)]">
        Back to Remediation
      </Link>

      <KillSwitchPanel
        state={switches}
        mayChange={canDo(role, "operateKillSwitch")}
        onChanged={() => void switchesQuery.mutate()}
      />

      <Section title="Policies" spacing="sm">
        <VStack gap="sm">
          <p className={MUTED}>
            Without a policy, a person must always approve. A rule for an action beats a rule for an account, which beats
            the organisation rule. No action currently qualifies for autonomous fixes. Environment and resource group rules
            are not available yet.
          </p>
          {saved && (
            <p role="status" className={TEXT}>
              {saved}
            </p>
          )}
          {policies.kind === "loading" && <Skeleton className="h-16 w-full" />}
          {policies.kind === "unknown" && (
            <Card>
              <VStack gap="xs">
                <p role="alert" className={TEXT}>
                  Policies: unknown. {policies.message}
                </p>
                <HStack>
                  <Button size="sm" variant="secondary" onClick={() => void policiesQuery.mutate()}>
                    Retry
                  </Button>
                </HStack>
              </VStack>
            </Card>
          )}
          {policies.kind === "known" && (
            <>
              {policies.items.length === 0 ? (
                <p className={TEXT}>No policy yet: a person must approve every fix.</p>
              ) : (
                <ul className="flex flex-col gap-2" aria-label="Policies">
                  {policies.items.map((p) => (
                    <li key={p.policyId}>
                      <PolicyCard policy={p} mayEdit={mayEdit} onEdit={() => open(p)} />
                    </li>
                  ))}
                </ul>
              )}
              {mayEdit && !editing && (
                <HStack>
                  <Button size="sm" onClick={() => open()}>
                    Add policy
                  </Button>
                </HStack>
              )}
              {mayEdit && editing && (
                <PolicyEditor
                  key={editing.n}
                  base={editing.base}
                  current={policies.items}
                  offers={offers.data}
                  offersError={offers.error?.message}
                  onCancel={() => setEditing(null)}
                  onSaved={(message) => {
                    setEditing(null);
                    setSaved(message);
                    void policiesQuery.mutate();
                  }}
                />
              )}
              {!mayEdit && <p className={MUTED}>Only an administrator can change policies.</p>}
            </>
          )}
        </VStack>
      </Section>
    </VStack>
  );
}
