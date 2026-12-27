"use client";

import * as React from "react";
import Link from "next/link";
import { Badge, Card, HStack, Section, VStack } from "@/lib/ui";
import { ADMIN_LABEL, kindLabel } from "@/lib/api/security-graph";
import {
  THREAT_CONTEXT_STATE_BADGE,
  threatContextReasonText,
  type ThreatAssetContext,
  type ThreatContext,
  type ThreatPrincipalRisk,
} from "@/lib/api/threat-context";
import { SeverityText } from "../../findings/FindingState";

const LABEL = "text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]";

/** Same-organisation enrichment context on a threat detection detail page. */
export function ThreatContextSection({ context }: { context?: ThreatContext | null }) {
  if (!context) {
    return (
      <Section title="Context" description="Open findings, internet reachability, and identity risk from your latest scans.">
        <Card>
          <VStack gap="xs">
            <HStack gap="xs" align="center" wrap>
              <Badge intent="warning" size="xs">Not known</Badge>
            </HStack>
            <p className="text-[var(--text-sm)] text-[var(--fg-muted)]">
              Context was not included by the server for this detection.
            </p>
          </VStack>
        </Card>
      </Section>
    );
  }

  return (
    <Section title="Context" description="Open findings, internet reachability, and identity risk from your latest scans. Never changes the detection severity.">
      <VStack gap="md">
        <PrincipalRiskCard principal={context.principal} />

        {context.assets.length === 0 ? (
          <Card>
            <VStack gap="xs">
              <p className={LABEL}>Resources</p>
              <p className="text-[var(--text-sm)] text-[var(--fg-muted)]">
                No resources were linked to this detection, so findings and internet reachability were not checked.
              </p>
            </VStack>
          </Card>
        ) : (
          <VStack gap="sm">
            {context.assets.map((asset, idx) => (
              <AssetContextCard key={`${asset.resource_id ?? asset.asset}-${idx}`} asset={asset} />
            ))}
            {context.assets_truncated && (
              <p role="status" className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                Only the first reported resources are shown here.
              </p>
            )}
          </VStack>
        )}
      </VStack>
    </Section>
  );
}

function PrincipalRiskCard({ principal }: { principal: ThreatPrincipalRisk }) {
  const badge = THREAT_CONTEXT_STATE_BADGE[principal.state];
  const id = principal.identity;

  return (
    <Card>
      <VStack gap="sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className={LABEL}>Identity risk</p>
          <Badge intent={badge.intent} size="xs">{badge.label}</Badge>
        </div>

        <p className="break-all font-mono text-[var(--text-xs)] text-[var(--fg)]">
          {principal.principal || "Not recorded"}
        </p>

        {principal.state === "known" && id ? (
          <VStack gap="xs">
            <HStack gap="sm" align="center" wrap className="text-[var(--text-xs)] text-[var(--fg-muted)]">
              <span className="font-medium text-[var(--fg)] break-words">{id.name || id.id}</span>
              <span>{kindLabel(id.kind)}</span>
              <span>Access: <span className="text-[var(--fg)]">{ADMIN_LABEL[id.admin]}</span></span>
              <span className="tabular-nums">Risk score: <span className="text-[var(--fg)]">{id.score}</span></span>
              {!id.complete && <Badge intent="warning" size="xs">Incomplete</Badge>}
            </HStack>

            {id.reasons.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-5 text-[var(--text-xs)] text-[var(--fg-muted)]">
                {id.reasons.map((r, i) => (
                  <li key={`${r.code}-${i}`} className="break-words">
                    {r.text} <span className="tabular-nums text-[var(--fg-subtle)]">(+{r.points})</span>
                  </li>
                ))}
              </ul>
            )}

            {!id.complete && id.unread.length > 0 && (
              <p className="break-words text-[var(--text-xs)] text-[var(--status-warning)]">
                Not fully read: {id.unread.map((u) => u.replaceAll("_", " ")).join(", ")}.
              </p>
            )}

            <div>
              <Link
                href={`/dashboard/identity-risk?identity=${encodeURIComponent(id.id)}`}
                className="text-[var(--text-xs)] text-[var(--fg)] underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)] rounded-sm"
              >
                Open identity risk
              </Link>
            </div>
          </VStack>
        ) : principal.state === "nothing_found" ? (
          <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">No risk details were reported for this identity.</p>
        ) : (
          <p className="break-words text-[var(--text-xs)] text-[var(--fg-muted)]">
            {threatContextReasonText(principal.reason)}
          </p>
        )}
      </VStack>
    </Card>
  );
}

function AssetContextCard({ asset }: { asset: ThreatAssetContext }) {
  const findingsBadge = THREAT_CONTEXT_STATE_BADGE[asset.findings.state];
  const exposureBadge =
    asset.exposure.state === "known" && asset.exposure.reachable === true
      ? asset.exposure.edge_state === "confirmed"
        ? { label: "Reachable from the internet", intent: "danger" as const }
        : { label: "May be reachable from the internet", intent: "warning" as const }
      : THREAT_CONTEXT_STATE_BADGE[asset.exposure.state];

  return (
    <Card>
      <VStack gap="md">
        <div className="min-w-0 border-b border-[var(--border-subtle)] pb-2">
          <p className="break-all font-mono text-[var(--text-xs)] text-[var(--fg)]">{asset.asset || "Unnamed resource"}</p>
          {asset.resource_type && (
            <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">{asset.resource_type}</p>
          )}
        </div>

        <VStack gap="xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className={LABEL}>Internet reachability</p>
            <Badge intent={exposureBadge.intent} size="xs">{exposureBadge.label}</Badge>
          </div>
          {asset.exposure.state === "known" && asset.exposure.reachable === true ? (
            <VStack gap="xs" className="text-[var(--text-xs)] text-[var(--fg-muted)]">
              <p className="break-words">
                {asset.exposure.edge_state === "confirmed"
                  ? "A confirmed path leads from the internet to this resource."
                  : "A possible path leads from the internet to this resource (at least one step is unconfirmed)."}
                {asset.exposure.path_hops !== undefined ? ` ${asset.exposure.path_hops} ${asset.exposure.path_hops === 1 ? "step" : "steps"}.` : ""}
              </p>
              {asset.exposure.path_node_kinds && asset.exposure.path_node_kinds.length > 0 && (
                <p className="break-words text-[var(--fg)]">
                  {asset.exposure.path_node_kinds.map(kindLabel).join(" → ")}
                </p>
              )}
            </VStack>
          ) : asset.exposure.state === "nothing_found" ? (
            <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
              No path from the internet was found in the latest security graph.
            </p>
          ) : (
            <p className="break-words text-[var(--text-xs)] text-[var(--fg-muted)]">
              {threatContextReasonText(asset.exposure.reason)}
            </p>
          )}
        </VStack>

        <VStack gap="xs" className="border-t border-[var(--border-subtle)] pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className={LABEL}>Open findings on this resource</p>
            <Badge intent={findingsBadge.intent} size="xs">{findingsBadge.label}</Badge>
          </div>

          {asset.findings.state === "known" && asset.findings.items.length > 0 ? (
            <VStack gap="xs">
              <ul className="space-y-1.5">
                {asset.findings.items.map((f) => (
                  <li key={f.id} className="flex flex-wrap items-center gap-2 min-w-0">
                    <SeverityText severity={f.severity} />
                    <Link
                      href={`/dashboard/findings/${encodeURIComponent(f.id)}`}
                      className="min-w-0 break-words text-[var(--text-xs)] text-[var(--fg)] underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)] rounded-sm"
                    >
                      {f.title || f.id}
                    </Link>
                  </li>
                ))}
              </ul>
              {asset.findings.truncated && (
                <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                  Showing {asset.findings.items.length} of {asset.findings.total} open findings.
                </p>
              )}
            </VStack>
          ) : asset.findings.state === "nothing_found" ? (
            <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">No open findings were recorded on this resource.</p>
          ) : (
            <p className="break-words text-[var(--text-xs)] text-[var(--fg-muted)]">
              {threatContextReasonText(asset.findings.reason)}
            </p>
          )}
        </VStack>
      </VStack>
    </Card>
  );
}
