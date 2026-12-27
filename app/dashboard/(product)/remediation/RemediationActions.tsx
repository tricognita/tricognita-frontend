"use client";

import { useRef, useState } from "react";
import { Button, HStack } from "@/lib/ui";
import type { ApprovalProgress, Remediation } from "@/lib/domain";
import { REMEDIATION_VERDICT, openRollbackOf, remediationActionVisibility, remediationRollbackOffered } from "@/lib/domain";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";
import { isOwnRequest, SELF_APPROVAL_REASON } from "@/lib/self-approval";
import { useRemediationMutations, useRemediations } from "@/lib/data/hooks";
import { EvidenceTrail } from "./EvidenceTrail";
import { RollbackButton } from "./RollbackButton";

/**
 * RemediationActions — controls that do what they say.
 *
 * These were disabled while there was no remediation API. There is one now, and
 * it is bounded: this component can only approve, reject or apply a request the
 * server already created and already bound to a tenant, account, region,
 * resource, control and allow-listed action. Nothing here describes a change.
 *
 * Capability still decides what is offered, and the server decides again. An
 * approver sees approve, reject and apply; an engineer sees the request they may
 * re-raise; a reader sees neither. Hiding a button is not authorization, so the
 * BFF re-checks the capability and the backend re-checks the scope.
 *
 * The verdict, not the state, is what tells the customer whether they are safe.
 * A request whose write succeeded but whose control still fails renders as
 * "Did not fix it", and the re-request control is offered for exactly that case.
 */

export function RemediationActions({ remediation }: { remediation: Remediation }) {
  const { role, email } = useSession();
  const ownRequest = isOwnRequest(remediation.requestedBy, email);
  const { approve, reject, apply, rollback, pending } = useRemediationMutations();
  const [recorded, setRecorded] = useState<ApprovalProgress | undefined>(undefined);
  const { data: all } = useRemediations();
  const [failed, setFailed] = useState<string | undefined>(undefined);
  // A rejection is recorded in the audit trail with the approver's own words, never a stock phrase.
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const inFlight = useRef(false);

  const mayApprove = canDo(role, "approveRemediation");
  const mayRequest = canDo(role, "requestRemediation");

  const { showApproval, showApply, showReRequest, ineffective } = remediationActionVisibility(
    remediation,
    mayApprove,
    mayRequest,
  );

  const showRollback = remediationRollbackOffered(remediation, mayApprove);
  const rollbackAsked = openRollbackOf(remediation.id, all ?? []) !== undefined;
  const mayReadEvidence = canDo(role, "viewRemediationEvidence");
  const progress =
    remediation.state === "PENDING_APPROVAL" ? (remediation.approvals ?? recorded) : undefined;

  if (!showApproval && !showApply && !showReRequest && !showRollback && !mayReadEvidence && !progress && !remediation.rollbackOf && !rollbackAsked) {
    return null;
  }

  async function guard(fn: () => Promise<unknown>) {
    // `pending` disables the buttons only after the next render; a second click in that gap would send the
    // decision twice.
    if (inFlight.current) return;
    inFlight.current = true;
    setFailed(undefined);
    try {
      await fn();
    } catch (e) {
      // Surfaced, never swallowed. A control that silently did nothing would
      // leave the reader believing their cloud had changed.
      setFailed(e instanceof Error ? e.message : String(e));
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <HStack gap="sm" align="center" className="w-full flex-wrap">
      {remediation.rollbackOf && (
        <span className="text-[10px] text-[var(--fg-muted)]">This request undoes an earlier fix.</span>
      )}

      {progress && (
        <span role="status" className="text-[10px] text-[var(--fg)]">
          {progress.have} of {progress.need} approvals
        </span>
      )}

      {showApproval && (
        <>
          {ownRequest && <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">{SELF_APPROVAL_REASON}</span>}
          <Button
            variant="secondary"
            size="sm"
            disabled={pending || ownRequest}
            title={ownRequest ? SELF_APPROVAL_REASON : undefined}
            onClick={() => void guard(async () => setRecorded(await approve(remediation.id)))}
          >
            {pending ? "Working…" : "Approve"}
          </Button>
          {rejecting ? (
            <>
              <input
                type="text"
                aria-label="Reason for rejecting this fix"
                placeholder="Why is this fix rejected?"
                maxLength={300}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="h-8 min-w-[14rem] rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2 text-[var(--text-sm)] text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]"
              />
              <Button
                variant="ghost"
                size="sm"
                disabled={pending || reason.trim() === ""}
                onClick={() =>
                  void guard(async () => {
                    await reject(remediation.id, reason.trim());
                    setRejecting(false);
                    setReason("");
                  })
                }
              >
                Confirm reject
              </Button>
              <Button variant="ghost" size="sm" disabled={pending} onClick={() => setRejecting(false)}>
                Cancel
              </Button>
            </>
          ) : (
            <Button variant="ghost" size="sm" disabled={pending} onClick={() => setRejecting(true)}>
              Reject
            </Button>
          )}
        </>
      )}

      {showApply && (
        <Button
          variant="secondary"
          size="sm"
          disabled={pending}
          onClick={() => void guard(() => apply(remediation.id))}
          title="Applies the change, then re-checks the control. The result of that check is the outcome."
        >
          {pending ? "Applying…" : "Apply fix"}
        </Button>
      )}

      {showReRequest && (
        <span className="text-[10px] text-[var(--fg-subtle)]">
          {ineffective
            ? REMEDIATION_VERDICT.NOT_EFFECTIVE.meaning
            : "This change did not go through. Raise it again from the control."}
        </span>
      )}

      {showRollback && !rollbackAsked && (
        <RollbackButton
          summary={remediation.summary}
          pending={pending}
          onConfirm={() => void guard(() => rollback(remediation.id))}
        />
      )}

      {rollbackAsked && (
        <span role="status" className="text-[10px] text-[var(--fg)]">
          Rollback requested. It is listed as its own request, and nothing changes until it is approved and applied.
        </span>
      )}

      {failed && (
        <span role="alert" className="text-[10px] text-[var(--intent-danger)] break-words">
          {failed}
        </span>
      )}

      {mayReadEvidence && <EvidenceTrail id={remediation.id} />}
    </HStack>
  );
}
