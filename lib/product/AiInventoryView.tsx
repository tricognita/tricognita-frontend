"use client";

import * as React from "react";
import { Badge, DataTable, DateTime, EmptyState, Section, VStack } from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { ASSET_STATE_LABEL, ASSET_STATE_MEANING } from "@/lib/api/assets";
import { aiAccountNote, aiEmptyText, coverageGaps, kindLabel, reasonText, type AiAsset, type AiInventory } from "@/lib/api/ai-assets";

/** AI assets by region, with what could not be read beside what was. `region` "" shows every region. */
export function AiInventoryView({
  inventory,
  region,
  accountName,
}: {
  inventory: AiInventory;
  region: string;
  accountName: (id: string, ref: string) => string;
}) {
  const nameOf = (id: string) => accountName(id, inventory.accounts.find((a) => a.id === id)?.ref ?? "");
  const assetNames = new Map(inventory.regions.flatMap((r) => r.assets.map((a) => [a.id, a.name || a.id] as const)));
  const regions = inventory.regions.filter((r) => !region || r.region === region);
  const notes = inventory.accounts.flatMap((a) => {
    const note = aiAccountNote(a);
    return note ? [{ id: a.id, note }] : [];
  });
  const simulated = inventory.regions.some((r) => r.coverage.some((c) => c.simulated));
  const empty = aiEmptyText(inventory.accounts);

  const columns: Column<AiAsset>[] = [
    {
      id: "name",
      header: "Asset",
      mobile: "title",
      cell: (a) => (
        <VStack gap="xs" className="min-w-0">
          <span className="break-words text-[var(--text-sm)] font-medium text-[var(--fg)]">{a.name || a.id}</span>
          <span className="text-[var(--text-xs)] text-[var(--fg-muted)]">{kindLabel(a.kind)}</span>
        </VStack>
      ),
    },
    {
      id: "state",
      header: "State",
      mobile: "status",
      cell: (a) => (
        <Badge size="xs" intent={a.state === "not_confirmed" ? "warning" : a.state === "present" ? "info" : "neutral"} title={ASSET_STATE_MEANING[a.state]}>
          {ASSET_STATE_LABEL[a.state]}
        </Badge>
      ),
    },
    { id: "account", header: "Account", mobile: "supporting", cell: (a) => nameOf(a.accountId) },
    { id: "seen", header: "Last seen", mobile: "supporting", cell: (a) => <DateTime value={a.lastSeenAt} variant="relative" /> },
    {
      id: "links",
      header: "Links",
      mobile: "supporting",
      cell: (a) => (
        <VStack gap="xs" className="min-w-0 text-[var(--text-xs)]">
          {a.links.map((l) => (
            <span key={l} className="break-all">{assetNames.get(l) ?? l}</span>
          ))}
          {a.linksReason && <span className="text-[var(--fg-muted)]">Links not assessed: {reasonText(a.linksReason)}</span>}
          {a.links.length === 0 && !a.linksReason && <span className="text-[var(--fg-muted)]">No links</span>}
        </VStack>
      ),
    },
  ];

  return (
    <VStack gap="lg">
      {simulated && <p className="text-[var(--text-xs)] text-[var(--fg)]">Some of what is shown here is simulated data.</p>}
      {notes.length > 0 && (
        <ul aria-label="Account coverage" className="space-y-1 text-[var(--text-xs)] text-[var(--fg-muted)]">
          {notes.map((n) => (
            <li key={n.id}><span className="font-medium text-[var(--fg)]">{nameOf(n.id)}:</span> {n.note}</li>
          ))}
        </ul>
      )}
      {regions.length === 0 ? (
        <EmptyState variant="bordered" title={empty.title} description={empty.description} />
      ) : (
        regions.map((r) => {
          const gaps = coverageGaps(r);
          return (
            <Section key={r.region} title={r.region} spacing="sm">
              <VStack gap="sm">
                {gaps.length > 0 && (
                  <ul aria-label={`Not assessed in ${r.region}`} className="space-y-1 text-[var(--text-xs)] text-[var(--fg-muted)]">
                    {gaps.map((g) => (
                      <li key={`${g.accountId}|${g.reason}`} className="break-words">
                        <span className="font-medium text-[var(--fg)]">Not assessed</span> in {nameOf(g.accountId)}, {g.reason}: {g.kinds}
                      </li>
                    ))}
                  </ul>
                )}
                {r.assets.length > 0 ? (
                  <DataTable caption={`AI assets in ${r.region}`} rows={r.assets} columns={columns} getRowKey={(a) => `${a.accountId}|${a.id}`} />
                ) : (
                  <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                    {gaps.length > 0
                      ? "No assets are listed. The kinds marked not assessed are unknown."
                      : r.coverage.length > 0
                        ? "None: every kind was read and no AI assets were found."
                        : "Nothing was read in this region."}
                  </p>
                )}
              </VStack>
            </Section>
          );
        })
      )}
    </VStack>
  );
}
