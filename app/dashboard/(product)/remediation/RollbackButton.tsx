"use client";

import { useState } from "react";
import { Button, HStack, Modal } from "@/lib/ui";

/** Asks to undo an applied fix. It only creates a request: the confirmation says a second person must approve it. */
export function RollbackButton({
  summary,
  pending,
  onConfirm,
}: {
  summary: string;
  pending: boolean;
  onConfirm: () => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button variant="ghost" size="sm" disabled={pending} onClick={() => setOpen(true)}>
        {pending ? "Working…" : "Roll back"}
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Request a rollback?"
        footer={
          <HStack gap="sm" justify="end" className="flex-wrap">
            <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => {
                setOpen(false);
                onConfirm();
              }}
            >
              Request rollback
            </Button>
          </HStack>
        }
      >
        <p className="text-[var(--text-xs)] text-[var(--fg)] break-words">{summary}</p>
        <p className="mt-2 text-[var(--text-xs)] text-[var(--fg-muted)]">
          This asks to restore the earlier setting. Nothing changes yet: a second person must approve the request first.
        </p>
      </Modal>
    </>
  );
}
