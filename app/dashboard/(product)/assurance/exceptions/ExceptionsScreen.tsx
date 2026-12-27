"use client";

import { useState } from "react";
import { Button, Section, VStack } from "@/lib/ui";
import { ExceptionsList, ResourceNamesNotice } from "@/lib/product";
import { activeExceptions, pastExceptions } from "@/lib/domain";
import { useControls, useExceptionMutations, useExceptions, useResources } from "@/lib/data";
import type { Exception } from "@/lib/domain";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";
import { QueryBoundary, SkeletonRows } from "../QueryBoundary";
import { AddExceptionForm } from "./AddExceptionForm";

/**
 * Exceptions — risk the customer accepted, in writing, with an expiry.
 *
 * An exception is never a way to make a failing control disappear: the control
 * keeps its status, and the acceptance is recorded next to it with an owner and
 * a date it lapses.
 */
export function ExceptionsScreen() {
  const { role, email } = useSession();
  const exceptions = useExceptions();
  const controls = useControls();
  const resources = useResources();

  const canManage = canDo(role, "manageExceptions");
  const [adding, setAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const { approve, revoke, error: actionError } = useExceptionMutations();

  // The mutation hook keeps and shows the server's own message (a 409 says why); the failure is not swallowed there.
  async function act(e: Exception, fn: (id: string) => Promise<Exception>) {
    setBusyId(e.id);
    try {
      await fn(e.id);
    } catch {
      /* shown below from actionError */
    } finally {
      setBusyId(null);
    }
  }
  const actions = {
    viewerEmail: email,
    canManage,
    busyId,
    onApprove: (e: Exception) => void act(e, approve),
    onRevoke: (e: Exception) => void act(e, revoke),
  };

  return (
    <VStack gap="xl">
      <ResourceNamesNotice query={resources} />
      <Section
        eyebrow="Active"
        title="Accepted risk"
        description="Every exception names who accepted it, why, and when it lapses. One awaiting approval excludes nothing yet."
        actions={
          canManage ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setAdding(true)}
            >
              Add exception
            </Button>
          ) : null
        }
      >
        {actionError && (
          <p role="alert" className="mb-2 text-[var(--text-sm)] text-[var(--intent-danger)]">
            {actionError.message}
          </p>
        )}
        <QueryBoundary
          query={exceptions}
          unavailableMessage="Risk your team has accepted in writing, with an expiry."
          skeleton={<SkeletonRows count={2} height="h-32" />}
        >
          {(data) => (
            <ExceptionsList
              exceptions={activeExceptions(data)}
              {...actions}
              controls={controls.data ?? []}
              resources={resources.data ?? []}
              emptyTitle="No active exceptions"
              emptyDescription="Nothing is currently excluded from the control that covers it."
            />
          )}
        </QueryBoundary>
      </Section>

      <Section
        eyebrow="Past"
        title="Expired and revoked"
        description="Kept on the record. An auditor asks what was accepted then, not only what is accepted now."
      >
        <QueryBoundary
          query={exceptions}
          unavailableMessage="Exceptions that have expired or been revoked."
          skeleton={<SkeletonRows count={1} height="h-32" />}
        >
          {(data) => (
            <ExceptionsList
              exceptions={pastExceptions(data)}
              controls={controls.data ?? []}
              resources={resources.data ?? []}
              emptyTitle="No past exceptions"
              emptyDescription="No exception has expired or been revoked yet."
            />
          )}
        </QueryBoundary>
      </Section>
      {canManage && adding && (
        <AddExceptionForm open onClose={() => setAdding(false)} controls={controls.data ?? []} resources={resources.data ?? []} />
      )}
    </VStack>
  );
}
