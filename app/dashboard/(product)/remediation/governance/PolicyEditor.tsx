"use client";

import { useState, type FormEvent } from "react";
import { Button, Card, HStack, VStack } from "@/lib/ui";
import { createPolicy } from "@/lib/api/remediation-governance";
import { blankPolicyForm, buildPolicyInput, DAY_NAMES, formFromPolicy, type PolicyForm } from "@/lib/api/adapters/remediation-governance";
import type { RemediationPolicyDTO } from "@/lib/api/dto/remediation-governance";
import type { RemediationOffer } from "@/lib/api/adapters/remediation";

const INPUT =
  "w-full min-w-0 px-2 py-1.5 rounded border border-[var(--sage-soft)] bg-[var(--ink-deep)] text-[var(--stone-100)] text-[var(--text-xs)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)] disabled:opacity-60";
const LABEL = "text-[var(--text-xs)] text-[var(--fg)]";
const FIELD = "flex flex-col gap-1 min-w-0";

/** One new policy version. Saved versions are never edited; a change is always a new one. */
export function PolicyEditor({
  base,
  current,
  offers,
  offersError,
  onSaved,
  onCancel,
}: {
  base?: RemediationPolicyDTO;
  current: RemediationPolicyDTO[];
  offers: RemediationOffer[] | undefined;
  offersError: string | undefined;
  onSaved: (message: string) => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState<PolicyForm>(() => (base ? formFromPolicy(base) : blankPolicyForm()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (change: Partial<PolicyForm>) => setForm((f) => ({ ...f, ...change }));
  const actions = [...new Set([...(offers ?? []).map((o) => o.action), ...(form.action ? [form.action] : [])])];

  async function submit(e: FormEvent) {
    e.preventDefault();
    const built = buildPolicyInput(form, current, base);
    if (!built.ok) return setError(built.error);
    setBusy(true);
    setError(null);
    try {
      const version = await createPolicy(built.input);
      onSaved(`Saved ${built.input.policyId} version ${version}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <form onSubmit={(e) => void submit(e)} aria-label={base ? `New version of ${base.policyId}` : "Add policy"}>
        <VStack gap="sm">
          <h3 className="text-[var(--text-sm)] font-medium text-[var(--fg)] break-all">
            {base ? `New version of ${base.policyId}` : "Add policy"}
          </h3>
          <label className={FIELD}>
            <span className={LABEL}>Applies to</span>
            <select className={INPUT} value={form.level} disabled={!!base} onChange={(e) => set({ level: e.target.value as PolicyForm["level"] })}>
              <option value="tenant">Whole organisation</option>
              <option value="account">One cloud account</option>
              <option value="action">One action</option>
            </select>
          </label>
          {form.level === "action" && (
            <label className={FIELD}>
              <span className={LABEL}>Action</span>
              <select className={INPUT} value={form.action} disabled={!!base} onChange={(e) => set({ action: e.target.value })}>
                <option value="">Choose an action</option>
                {actions.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
              {offersError && <span role="alert" className={LABEL}>The action list could not be loaded: {offersError}</span>}
            </label>
          )}
          {form.level !== "tenant" && (
            <label className={FIELD}>
              <span className={LABEL}>
                AWS account number or Azure subscription ID{form.level === "action" ? " (optional)" : ""}
              </span>
              <input className={INPUT} value={form.accountId} disabled={!!base} onChange={(e) => set({ accountId: e.target.value })} autoComplete="off" spellCheck={false} />
            </label>
          )}
          <label className={FIELD}>
            <span className={LABEL}>Mode</span>
            <select className={INPUT} value={form.mode} onChange={(e) => set({ mode: e.target.value as PolicyForm["mode"] })}>
              <option value="APPROVAL_BASED">A person must approve</option>
              <option value="MANUAL">Guidance only (no change by Tricognita)</option>
            </select>
          </label>
          {form.mode !== "MANUAL" && (
            <>
              <label className={FIELD}>
                <span className={LABEL}>Approvers needed</span>
                <select className={INPUT} value={form.approvals} onChange={(e) => set({ approvals: Number(e.target.value) })}>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              <label className={FIELD}>
                <span className={LABEL}>Approval lasts (minutes, 5 to 10080; empty means 30)</span>
                <input className={INPUT} type="number" min={5} max={10080} value={form.ttlMinutes} onChange={(e) => set({ ttlMinutes: e.target.value })} />
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={form.windowOn} onChange={(e) => set({ windowOn: e.target.checked })} />
                <span className={LABEL}>Only change things inside a maintenance window</span>
              </label>
              {form.windowOn && (
                <fieldset className="flex flex-col gap-2 min-w-0">
                  <legend className={LABEL}>Maintenance window</legend>
                  <label className={FIELD}>
                    <span className={LABEL}>Time zone (for example Europe/London)</span>
                    <input className={INPUT} value={form.tz} onChange={(e) => set({ tz: e.target.value })} autoComplete="off" spellCheck={false} />
                  </label>
                  <div className="flex flex-wrap gap-3">
                    {DAY_NAMES.map((name, day) => (
                      <label key={name} className="flex items-center gap-1">
                        <input
                          type="checkbox"
                          checked={form.days.includes(day)}
                          onChange={(e) => set({ days: e.target.checked ? [...form.days, day] : form.days.filter((d) => d !== day) })}
                        />
                        <span className={LABEL}>{name}</span>
                      </label>
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-3">
                    <label className={FIELD}>
                      <span className={LABEL}>Start</span>
                      <input className={INPUT} type="time" value={form.start} onChange={(e) => set({ start: e.target.value })} />
                    </label>
                    <label className={FIELD}>
                      <span className={LABEL}>End (earlier than start means next day)</span>
                      <input className={INPUT} type="time" value={form.end} onChange={(e) => set({ end: e.target.value })} />
                    </label>
                  </div>
                </fieldset>
              )}
            </>
          )}
          <label className={FIELD}>
            <span className={LABEL}>Expires (optional, your local time)</span>
            <input className={INPUT} type="datetime-local" value={form.expires} onChange={(e) => set({ expires: e.target.value })} />
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={form.disabled} onChange={(e) => set({ disabled: e.target.checked })} />
            <span className={LABEL}>Disabled (this policy is ignored)</span>
          </label>
          {error && (
            <p role="alert" className="text-[var(--text-xs)] text-[var(--fg)] break-words">
              {error}
            </p>
          )}
          <HStack gap="sm" className="flex-wrap">
            <Button type="submit" size="sm" disabled={busy}>
              {busy ? "Saving…" : "Save"}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
              Cancel
            </Button>
          </HStack>
        </VStack>
      </form>
    </Card>
  );
}
