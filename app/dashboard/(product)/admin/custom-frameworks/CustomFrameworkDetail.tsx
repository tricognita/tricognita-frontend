"use client";

import * as React from "react";
import {
  Button,
  Card,
  CardBody,
  CardHeader,
  DateTime,
  EmptyState,
  HStack,
  Section,
  VStack,
} from "@/lib/ui";
import { ControlStatusBadge } from "@/lib/product";
import {
  normalizeFrameworkStatus,
  notAssessedReasonText,
  toDomainNotAssessedReason,
  type CustomFrameworkDetail as CustomFrameworkDetailData,
} from "@/lib/api/custom-frameworks";

interface CustomFrameworkDetailProps {
  framework: CustomFrameworkDetailData;
  mayChange: boolean;
  busy: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onClose: () => void;
}

export function CustomFrameworkDetail({
  framework,
  mayChange,
  busy,
  onEdit,
  onDelete,
  onClose,
}: CustomFrameworkDetailProps) {
  const { summary } = framework;

  return (
    <Card density="comfortable" className="border-[var(--border-default)] bg-[var(--surface-raised)]">
      <CardHeader
        eyebrow="Framework detail"
        title={
          <span className="break-words whitespace-normal">
            {framework.name}
            {framework.version ? ` (${framework.version})` : ""}
          </span>
        }
        description={
          framework.description ? (
            <span className="break-words">{framework.description}</span>
          ) : (
            "No description."
          )
        }
        actions={
          <HStack gap="xs" align="center" className="flex-wrap justify-end">
            {mayChange && (
              <>
                <Button size="sm" variant="secondary" disabled={busy} onClick={onEdit}>
                  Edit
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  disabled={busy}
                  aria-label={`Delete ${framework.name}`}
                  onClick={onDelete}
                >
                  Delete
                </Button>
              </>
            )}
            <Button size="sm" variant="ghost" onClick={onClose}>
              Close
            </Button>
          </HStack>
        }
      />

      <CardBody>
        <VStack gap="md">
          <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
            Last updated <DateTime value={framework.updated_at} variant="absolute" />. Results come from your stored control
            evaluations. Not assessed is never counted as passing.
          </p>

          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-5" aria-label="Requirement totals">
            {[
              { label: "Total", value: summary.requirements_total, tone: "text-[var(--fg)]" },
              { label: "Passing", value: summary.requirements_passing, tone: "text-[var(--status-success)]" },
              { label: "Failing", value: summary.requirements_failing, tone: "text-[var(--status-danger)]" },
              { label: "Drifted", value: summary.requirements_drifted, tone: "text-[var(--status-warning)]" },
              { label: "Not assessed", value: summary.requirements_not_assessed, tone: "text-[var(--fg-muted)]" },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded-[var(--radius-tight)] border border-[var(--border-subtle)] bg-[var(--surface-base)] p-3"
              >
                <dt className="text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]">{item.label}</dt>
                <dd className={`mt-1 text-lg font-semibold tabular-nums ${item.tone}`}>{item.value}</dd>
              </div>
            ))}
          </dl>

          {framework.sections.length === 0 ? (
            <EmptyState
              variant="bordered"
              title="No sections yet"
              description="This framework has no sections or requirements yet."
            />
          ) : (
            <VStack gap="md">
              {framework.sections.map((section, sIdx) => (
                <Section
                  key={`${sIdx}-${section.title}`}
                  title={<span className="break-words">{section.title}</span>}
                  description={section.description ? <span className="break-words">{section.description}</span> : undefined}
                  spacing="sm"
                  className="mb-0"
                >
                  {section.requirements.length === 0 ? (
                    <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">No requirements in this section.</p>
                  ) : (
                    <ul className="space-y-3">
                      {section.requirements.map((req) => {
                        const reqStatus = normalizeFrameworkStatus(req.status);
                        return (
                          <li
                            key={req.id}
                            className="rounded-[var(--radius-tight)] border border-[var(--border-subtle)] bg-[var(--surface-base)] p-3"
                          >
                            <VStack gap="xs">
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div className="min-w-0 flex-1">
                                  <p className="break-words text-[var(--text-sm)] font-medium text-[var(--fg)]">
                                    <span className="font-mono text-[var(--fg-muted)]">{req.id}</span>{" "}
                                    {req.title}
                                  </p>
                                  {req.description && (
                                    <p className="mt-0.5 break-words text-[var(--text-xs)] text-[var(--fg-muted)]">
                                      {req.description}
                                    </p>
                                  )}
                                </div>
                                <ControlStatusBadge
                                  status={reqStatus}
                                  reason={reqStatus === "NOT_ASSESSED" ? toDomainNotAssessedReason(req.not_assessed_reason) : undefined}
                                  size="xs"
                                />
                              </div>

                              {reqStatus === "NOT_ASSESSED" && (
                                <p className="break-words text-[var(--text-xs)] text-[var(--fg-muted)]">
                                  Reason: {notAssessedReasonText(req.not_assessed_reason)}
                                </p>
                              )}

                              {req.last_assessed && (
                                <p className="text-[var(--text-xs)] text-[var(--fg-subtle)]">
                                  Last assessed: <DateTime value={req.last_assessed} variant="absolute" />
                                </p>
                              )}

                              {req.controls.length > 0 && (
                                <div className="mt-1 border-t border-[var(--border-subtle)] pt-2">
                                  <p className="mb-1 text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]">
                                    Linked controls ({req.controls.length})
                                  </p>
                                  <ul className="space-y-1.5">
                                    {req.controls.map((ctl) => {
                                      const ctlStatus = normalizeFrameworkStatus(ctl.status);
                                      return (
                                        <li
                                          key={ctl.id}
                                          className="flex flex-wrap items-start justify-between gap-2 text-[var(--text-xs)]"
                                        >
                                          <div className="min-w-0 flex-1">
                                            <span className="font-mono text-[var(--fg)]">{ctl.id}</span>
                                            {ctl.name && <span className="break-words text-[var(--fg-muted)]"> · {ctl.name}</span>}
                                            <span className="block text-[var(--fg-subtle)] tabular-nums">
                                              {ctl.resources_in_scope} in scope · {ctl.resources_failing} failing
                                              {ctlStatus === "NOT_ASSESSED"
                                                ? ` · ${notAssessedReasonText(ctl.not_assessed_reason)}`
                                                : ""}
                                            </span>
                                          </div>
                                          <ControlStatusBadge
                                            status={ctlStatus}
                                            reason={
                                              ctlStatus === "NOT_ASSESSED"
                                                ? toDomainNotAssessedReason(ctl.not_assessed_reason)
                                                : undefined
                                            }
                                            size="xs"
                                          />
                                        </li>
                                      );
                                    })}
                                  </ul>
                                </div>
                              )}
                            </VStack>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </Section>
              ))}
            </VStack>
          )}
        </VStack>
      </CardBody>
    </Card>
  );
}
