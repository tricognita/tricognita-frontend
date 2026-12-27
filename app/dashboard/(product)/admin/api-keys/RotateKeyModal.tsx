"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Modal, VStack } from "@/lib/ui";
import type { ApiKeyRow } from "@/lib/api/admin";
import {
  API_KEY_GRACE_OPTIONS,
  apiKeyRotateErrorText,
  rotateApiKey,
  type ApiKeyGraceHours,
  type ApiKeyRotationResult,
} from "@/lib/api/api-keys";

const INPUT =
  "rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-[var(--text-sm)] text-[var(--fg)] w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]";
const LABEL = "text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]";

/** Modal to rotate an active key with a chosen grace period for the old key. */
export function RotateKeyModal({
  target,
  onClose,
  onRotated,
}: {
  target: ApiKeyRow | null;
  onClose: () => void;
  onRotated: (result: ApiKeyRotationResult) => void;
}) {
  const [graceHours, setGraceHours] = useState<ApiKeyGraceHours>(24);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  useEffect(() => {
    if (!target) return;
    setGraceHours(24);
    setError(null);
  }, [target]);

  async function confirm() {
    if (!target || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await rotateApiKey(target.id, graceHours);
      onRotated(result);
    } catch (err) {
      setError(apiKeyRotateErrorText(err));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal
      open={target !== null}
      onClose={() => {
        if (!busy) onClose();
      }}
      title={target ? `Rotate ${target.name}` : "Rotate key"}
      footer={
        <>
          <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" variant="primary" size="sm" loading={busy} disabled={busy} onClick={() => void confirm()}>
            Rotate key
          </Button>
        </>
      }
    >
      <VStack gap="sm">
        <p className="text-[var(--text-sm)] text-[var(--fg)]">
          This creates a new key with the same name, scopes and period (capped by your organisation&rsquo;s limit). The new key is shown once.
        </p>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Keep old key valid for</span>
          <select
            name="grace_hours"
            className={INPUT}
            value={graceHours}
            disabled={busy}
            onChange={(e) => setGraceHours(Number(e.target.value) as ApiKeyGraceHours)}
          >
            {API_KEY_GRACE_OPTIONS.map((opt) => (
              <option key={opt.hours} value={opt.hours}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
          If the old key already expires sooner, it will not be extended.
        </p>
        {error && (
          <p role="alert" className="text-[var(--text-xs)] text-[var(--fg)]">
            {error}
          </p>
        )}
      </VStack>
    </Modal>
  );
}
