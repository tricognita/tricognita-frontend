"use client";

import { useState } from "react";
import { Badge, Button, Card, ConfirmDangerous, DateTime, HStack, Section, Skeleton, VStack } from "@/lib/ui";
import { ACCOUNT_ID, setKillSwitch } from "@/lib/api/remediation-governance";
import { switchState, type Loaded } from "@/lib/api/adapters/remediation-governance";
import type { KillSwitchDTO } from "@/lib/api/dto/remediation-governance";

const INPUT =
  "w-full min-w-0 px-2 py-1.5 rounded border border-[var(--sage-soft)] bg-[var(--ink-deep)] text-[var(--stone-100)] text-[var(--text-xs)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]";
const TEXT = "text-[var(--text-xs)] text-[var(--fg)] break-words";
const MUTED = "text-[var(--text-xs)] text-[var(--fg-muted)] break-words";

type Pending = { accountId: string; engaged: boolean; reason: string };

export function KillSwitchPanel({
  state,
  mayChange,
  onChanged,
}: {
  state: Loaded<KillSwitchDTO>;
  mayChange: boolean;
  onChanged: () => void;
}) {
  const [accountId, setAccountId] = useState("");
  const [reason, setReason] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function apply(p: Pending) {
    setPending(null);
    setBusy(true);
    setError(null);
    try {
      await setKillSwitch(p.accountId, p.engaged, p.reason);
      setReason("");
      setAccountId("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      // Reload either way: after a failure the state may still have changed.
      onChanged();
    }
  }

  const org = switchState(state, "");
  const rows = state.kind === "known" ? state.items : [];
  const account = accountId.trim();
  const phrase = pending?.accountId || (pending?.engaged ? "STOP FIXES" : "ALLOW FIXES");

  return (
    <Section title="Kill switch" description="While it is on, Tricognita applies no fix." spacing="sm">
      <VStack gap="sm">
        {state.kind === "loading" && <Skeleton className="h-16 w-full" />}
        {state.kind === "unknown" && (
          <Card>
            <VStack gap="xs">
              <p role="alert" className={TEXT}>
                Kill switch: unknown. Do not assume it is off. {state.message}
              </p>
              <HStack>
                <Button size="sm" variant="secondary" onClick={onChanged}>
                  Retry
                </Button>
              </HStack>
            </VStack>
          </Card>
        )}
        {state.kind === "known" && (
          <Card>
            <VStack gap="sm">
              <HStack gap="sm" justify="between" className="flex-wrap">
                <span className="text-[var(--text-sm)] font-medium text-[var(--fg)]">Whole organisation</span>
                <Badge intent={org === "on" ? "danger" : "neutral"}>{org === "on" ? "On: fixes stopped" : "Off"}</Badge>
              </HStack>
              <ul className="flex flex-col gap-2" aria-label="Kill switch records">
                {rows.map((k) => (
                  <li key={k.accountId} className="flex flex-col gap-1 min-w-0">
                    <p className={TEXT}>
                      {k.accountId ? `Account ${k.accountId}` : "Organisation"}: {k.engaged ? "on" : "off"}
                      {k.reason ? `. ${k.reason}` : ""}
                    </p>
                    <p className={MUTED}>
                      {k.actor}, <DateTime value={k.updatedAt} variant="both" />
                    </p>
                    {mayChange && k.engaged && (
                      <HStack>
                        <Button size="sm" variant="secondary" disabled={busy} onClick={() => setPending({ accountId: k.accountId, engaged: false, reason: "" })}>
                          Release {k.accountId ? `account ${k.accountId}` : "organisation"}
                        </Button>
                      </HStack>
                    )}
                  </li>
                ))}
              </ul>
              {org === "on" && <p className={MUTED}>The organisation switch stops every account, whatever its own switch says.</p>}
            </VStack>
          </Card>
        )}

        {mayChange ? (
          <Card>
            <VStack gap="sm">
              <h3 className="text-[var(--text-sm)] font-medium text-[var(--fg)]">Stop fixes</h3>
              <label className="flex flex-col gap-1">
                <span className={TEXT}>AWS account number or Azure subscription ID (empty means the whole organisation)</span>
                <input className={INPUT} value={accountId} onChange={(e) => setAccountId(e.target.value)} autoComplete="off" spellCheck={false} />
              </label>
              <label className="flex flex-col gap-1">
                <span className={TEXT}>Reason (required)</span>
                <input className={INPUT} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} autoComplete="off" />
              </label>
              <p className={MUTED}>Releasing a switch needs a sign-in with your authenticator code.</p>
              <HStack>
                <Button
                  size="sm"
                  variant="danger"
                  disabled={busy || reason.trim() === "" || (account !== "" && !ACCOUNT_ID.test(account))}
                  onClick={() => setPending({ accountId: account, engaged: true, reason: reason.trim() })}
                >
                  {busy ? "Working…" : "Stop fixes"}
                </Button>
              </HStack>
            </VStack>
          </Card>
        ) : (
          <p className={MUTED}>Read only. An administrator or security operations can change the kill switch.</p>
        )}
        {error && (
          <p role="alert" className={TEXT}>
            {error}
          </p>
        )}
        <ConfirmDangerous
          open={pending !== null}
          onClose={() => setPending(null)}
          title={pending?.engaged ? "Stop fixes" : "Allow fixes again"}
          description={`${pending?.accountId ? `Account ${pending.accountId}` : "Your whole organisation"}: ${
            pending?.engaged ? "no fix will be applied until the switch is released." : "approved fixes can be applied again."
          }`}
          confirmPhrase={phrase}
          confirmLabel={pending?.engaged ? "Stop fixes" : "Release"}
          onConfirm={async () => {
            if (pending) await apply(pending);
          }}
        />
      </VStack>
    </Section>
  );
}
