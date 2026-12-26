"use client";

import * as React from "react";
import { saveOwnership, type ApiFinding } from "@/lib/api/current-findings";
import { fetchAssignees, type Assignee, type OwnershipUpdate } from "@/lib/api/finding-ownership";
import { OwnershipForm, OwnershipSummary } from "@/lib/product/FindingOwnership";
import { canDo } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";
import { Button, Card, VStack } from "@/lib/ui";

/** Ownership of one finding: read only, or with the edit form for the roles that may assign. */
export function OwnershipPanel({ finding, onSaved, onReload }: { finding: ApiFinding; onSaved: (f: ApiFinding) => void; onReload: () => void }) {
  const { role } = useSession();
  const [editing, setEditing] = React.useState(false);
  const [saved, setSaved] = React.useState(false);
  const [people, setPeople] = React.useState<Assignee[] | null>(null);
  const [peopleError, setPeopleError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!editing) return;
    let live = true;
    setPeopleError(null);
    fetchAssignees()
      .then((p) => {
        if (live) setPeople(p);
      })
      .catch(() => {
        if (live) setPeopleError("The list of people could not be loaded. You can still change the date and note.");
      });
    return () => {
      live = false;
    };
  }, [editing]);

  async function save(update: OwnershipUpdate) {
    onSaved(await saveOwnership(finding.id, update));
    setEditing(false);
    setSaved(true);
  }

  return (
    <Card>
      <VStack gap="sm">
        {editing ? (
          <OwnershipForm
            ownership={finding.ownership ?? null}
            people={people}
            peopleError={peopleError}
            onSave={save}
            onCancel={() => setEditing(false)}
            onReload={onReload}
          />
        ) : (
          <>
            <OwnershipSummary ownership={finding.ownership ?? null} assigned={finding.assigned ?? null} sla={finding.sla ?? null} />
            {canDo(role, "manageExceptions") && (
              <div>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setSaved(false);
                    setEditing(true);
                  }}
                >
                  Change owner or due date
                </Button>
              </div>
            )}
          </>
        )}
        <p role="status" className="text-[var(--text-xs)] text-[var(--fg-muted)]">
          {saved ? "Saved." : ""}
        </p>
      </VStack>
    </Card>
  );
}
