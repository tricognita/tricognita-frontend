"use client";

import * as React from "react";
import {
  KEEP_OWNER,
  NOTE_MAX,
  initialDraft,
  assignedLabel,
  ownerLabel,
  ownershipErrorText,
  ownershipUpdate,
  type AssignedOwner,
  type Assignee,
  type FindingOwnership,
  type OwnershipDraft,
  type OwnershipUpdate,
} from "@/lib/api/finding-ownership";
import { ApiError } from "@/lib/api/client";
import type { FindingSla } from "@/lib/api/finding-sla";
import { FindingDue } from "@/lib/product/FindingDue";
import { Button, VStack } from "@/lib/ui";

/** The read view of a finding's ownership, and the form for the roles that may assign. */

const field =
  "rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-[var(--text-sm)] text-[var(--fg)]";
const label = "text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]";

export function OwnershipSummary({ ownership, assigned, sla }: { ownership: FindingOwnership | null; assigned?: AssignedOwner | null; sla: FindingSla | null }) {
  return (
    <dl className="grid gap-3 sm:grid-cols-2">
      <div>
        <dt className={label}>Owner</dt>
        <dd className="text-[var(--text-sm)] text-[var(--fg)]">
          {assigned?.source === "rule" ? assignedLabel(assigned) : ownerLabel(ownership)}
          {assigned?.source === "rule" && (
            <span className="block text-[var(--text-xs)] text-[var(--fg-muted)]">
              Set by an <a className="underline" href={`/dashboard/ownership#rule-${assigned.rule_id ?? ""}`}>ownership rule</a>. Choosing someone here overrides it for this finding.
            </span>
          )}
          {ownership?.owner?.email ? <span className="block text-[var(--text-xs)] text-[var(--fg-muted)]">{ownership.owner.email}</span> : null}
        </dd>
      </div>
      <div>
        <dt className={label}>Due date</dt>
        <dd className="text-[var(--text-sm)] text-[var(--fg)]">
          <FindingDue ownership={ownership} sla={sla} />
        </dd>
      </div>
      <div className="sm:col-span-2">
        <dt className={label}>Note</dt>
        <dd className="whitespace-pre-wrap break-words text-[var(--text-sm)] text-[var(--fg)]">{ownership?.note || "—"}</dd>
      </div>
    </dl>
  );
}

export function OwnershipForm({
  ownership,
  people,
  peopleError,
  onSave,
  onCancel,
  onReload,
}: {
  ownership: FindingOwnership | null;
  /** null while the list is loading. */
  people: Assignee[] | null;
  peopleError?: string | null;
  onSave: (update: OwnershipUpdate) => Promise<void>;
  onCancel: () => void;
  onReload: () => void;
}) {
  const [draft, setDraft] = React.useState<OwnershipDraft>(() => initialDraft(ownership));
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<{ text: string; conflict: boolean } | null>(null);
  // State updates lag a fast second press; the ref does not.
  const inFlight = React.useRef(false);
  const current = ownership?.owner ?? null;
  const options = people ?? [];

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError(null);
    try {
      await onSave(ownershipUpdate(ownership, draft));
    } catch (err) {
      setError({ text: ownershipErrorText(err), conflict: err instanceof ApiError && err.status === 409 });
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} noValidate aria-label="Change ownership">
      <VStack gap="sm">
        {ownership?.owner_inactive && (
          <p role="alert" className="text-[var(--text-xs)] text-[var(--intent-danger)]">
            The person assigned to this finding is no longer active. Saving keeps them on record unless you choose someone else or
            Unassigned.
          </p>
        )}
        <label className="flex flex-col gap-1">
          <span className={label}>Owner</span>
          <select className={field} value={draft.owner} disabled={saving} onChange={(e) => setDraft({ ...draft, owner: e.target.value })}>
            {ownership?.owner_inactive && <option value={KEEP_OWNER}>Keep the current owner (no longer active)</option>}
            <option value="">Unassigned</option>
            {current && !options.some((p) => p.id === current.id) && <option value={current.id}>{ownerLabel(ownership)}</option>}
            {options.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name || "Unnamed user"}
              </option>
            ))}
          </select>
          {people === null && !peopleError && <span className="text-[10px] text-[var(--fg-subtle)]">Loading people…</span>}
          {peopleError && <span role="alert" className="text-[10px] text-[var(--intent-danger)]">{peopleError}</span>}
        </label>

        <label className="flex flex-col gap-1">
          <span className={label}>Due date</span>
          <input type="date" className={field} value={draft.due} disabled={saving} onChange={(e) => setDraft({ ...draft, due: e.target.value })} />
          <span className="text-[10px] text-[var(--fg-subtle)]">Empty: your organisation&apos;s deadline applies, if there is one.</span>
        </label>

        <label className="flex flex-col gap-1">
          <span className={label}>Note (up to {NOTE_MAX} characters)</span>
          <textarea
            className={field}
            rows={3}
            maxLength={NOTE_MAX}
            value={draft.note}
            disabled={saving}
            onChange={(e) => setDraft({ ...draft, note: e.target.value })}
          />
        </label>

        {error && (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-[var(--text-xs)] text-[var(--intent-danger)]">
            <span>{error.text}</span>
            {error.conflict && (
              <Button type="button" variant="secondary" size="sm" onClick={onReload}>
                Reload
              </Button>
            )}
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" size="sm" loading={saving} disabled={saving}>
            Save
          </Button>
          <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => setDraft({ owner: "", due: "", note: "" })}>
            Clear fields
          </Button>
          <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </VStack>
    </form>
  );
}
