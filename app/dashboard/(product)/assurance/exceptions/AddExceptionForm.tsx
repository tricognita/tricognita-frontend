"use client";

import { useRef, useState } from "react";
import { Button, Modal, VStack } from "@/lib/ui";
import {
  EXCEPTION_MAX_DAYS,
  EXCEPTION_REASON_MAX,
  checkExceptionDraft,
  latestExpiryDate,
  type Control,
  type Resource,
} from "@/lib/domain";
import { useExceptionMutations } from "@/lib/data/hooks";

/**
 * AddExceptionForm — records an accepted risk. It becomes PENDING: nothing is excluded until a different manager
 * approves it. The Idempotency-Key is created when the form opens and replaced whenever a field changes, so a
 * retry of the same submit is safe and a changed request is never mistaken for a replay.
 */

const field =
  "rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-[var(--text-sm)] text-[var(--fg)]";
const label = "text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]";
const MAX_RESOURCES = 100;

export function AddExceptionForm({
  open,
  onClose,
  controls,
  resources,
}: {
  open: boolean;
  onClose: () => void;
  controls: Control[];
  resources: Resource[];
}) {
  const [controlId, setControlId] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [reason, setReason] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [done, setDone] = useState(false);
  // The key and the exact expiry it was first sent with: a retry must repeat the same request, not a later clock.
  const sent = useRef<{ key: string; expiresAt: string } | null>(null);
  const { create, pending, error } = useExceptionMutations();

  // Clock read once per mount and again at submit; render stays pure.
  const [now, setNow] = useState(() => Date.now());
  const check = checkExceptionDraft({ controlId, reason, expiresOn }, now);
  const errors = submitted ? check.errors : {};

  function edit<T>(set: (v: T) => void) {
    return (v: T) => {
      sent.current = null; // a changed request gets a new key
      set(v);
    };
  }

  // The screen mounts this only while it is open, so closing clears everything. Not while a request is in flight.
  function handleClose() {
    if (!pending) onClose();
  }

  async function submit() {
    const fresh = Date.now();
    setNow(fresh);
    setSubmitted(true);
    const { errors: found, expiresAt } = checkExceptionDraft({ controlId, reason, expiresOn }, fresh);
    if (!expiresAt || Object.keys(found).length > 0) return;
    sent.current ??= { key: crypto.randomUUID(), expiresAt };
    try {
      await create({ controlId, resourceIds: picked, reason, expiresAt: sent.current.expiresAt }, sent.current.key);
      setDone(true);
    } catch {
      // The error is shown from the hook; the key is kept so pressing again is a safe retry.
    }
  }

  if (done) {
    return (
      <Modal open={open} onClose={handleClose} title="Exception recorded">
        <VStack gap="sm">
          <p className="text-[var(--text-sm)] text-[var(--fg)]">
            The exception is awaiting approval. It excludes nothing until a manager other than you approves it.
          </p>
          <Button variant="secondary" size="sm" onClick={handleClose}>
            Done
          </Button>
        </VStack>
      </Modal>
    );
  }

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title="Add exception"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={handleClose} disabled={pending}>
            Cancel
          </Button>
          <Button variant="primary" size="sm" onClick={() => void submit()} loading={pending}>
            Record exception
          </Button>
        </>
      }
    >
      <VStack gap="sm">
        <label className="flex flex-col gap-1">
          <span className={label}>Control</span>
          <select className={field} value={controlId} disabled={pending} onChange={(e) => edit(setControlId)(e.target.value)}>
            <option value="">Choose a control</option>
            {controls.map((c) => (
              <option key={c.id} value={c.id}>
                {c.id} — {c.name}
              </option>
            ))}
          </select>
          {errors.controlId && <span role="alert" className="text-[10px] text-[var(--intent-danger)]">{errors.controlId}</span>}
        </label>

        <fieldset className="flex flex-col gap-1" disabled={pending}>
          <legend className={label}>Resources (optional)</legend>
          <div className="max-h-32 overflow-y-auto rounded-[var(--radius)] border border-[var(--border)] p-2">
            {resources.length === 0 && <span className="text-[10px] text-[var(--fg-subtle)]">No resources to choose from.</span>}
            {resources.map((r) => (
              <label key={r.id} className="flex items-center gap-2 text-[var(--text-xs)] text-[var(--fg)]">
                <input
                  type="checkbox"
                  checked={picked.includes(r.id)}
                  disabled={!picked.includes(r.id) && picked.length >= MAX_RESOURCES}
                  onChange={(e) => edit(setPicked)(e.target.checked ? [...picked, r.id] : picked.filter((x) => x !== r.id))}
                />
                {r.label}
              </label>
            ))}
          </div>
          <span className="text-[10px] text-[var(--fg-subtle)]">Leave empty to cover the whole control. Up to {MAX_RESOURCES}.</span>
        </fieldset>

        <label className="flex flex-col gap-1">
          <span className={label}>Reason</span>
          <textarea
            className={field}
            rows={4}
            maxLength={EXCEPTION_REASON_MAX + 200}
            value={reason}
            disabled={pending}
            onChange={(e) => edit(setReason)(e.target.value)}
          />
          {errors.reason && <span role="alert" className="text-[10px] text-[var(--intent-danger)]">{errors.reason}</span>}
        </label>

        <label className="flex flex-col gap-1">
          <span className={label}>Expires on (within {EXCEPTION_MAX_DAYS} days)</span>
          <input
            type="date"
            className={field}
            value={expiresOn}
            min={new Date(now).toISOString().slice(0, 10)}
            max={latestExpiryDate(now)}
            disabled={pending}
            onChange={(e) => edit(setExpiresOn)(e.target.value)}
          />
          {errors.expiresOn && <span role="alert" className="text-[10px] text-[var(--intent-danger)]">{errors.expiresOn}</span>}
        </label>

        {error && (
          <span role="alert" className="text-[var(--text-xs)] text-[var(--intent-danger)]">
            {error.message}
          </span>
        )}
      </VStack>
    </Modal>
  );
}
