"use client";

import * as React from "react";
import { Badge } from "@/lib/ui";
import { rbacRoleSourceText, rbacScopeText, type RbacDetail } from "@/lib/api/cloud-views";

/**
 * Plain-text attribution for a Kubernetes RBAC finding (API/k8s/rbac.go).
 * All values come from submitted manifests or built-in roles and are rendered as text nodes only.
 */
export function RbacDetails({ rbac }: { rbac: RbacDetail }) {
  const roleMissing = rbac.roleSource === "role_not_submitted";
  const whoText = !rbac.bound
    ? "None bound in this file"
    : rbac.subjects.length > 0
      ? rbac.subjects.join(", ")
      : "None listed";
  const bindingText = !rbac.bound
    ? "Not bound in this file"
    : rbac.bindings.length > 0
      ? rbac.bindings.join(", ")
      : "None listed";

  return (
    <div className="mt-1 rounded-[var(--radius-panel)] border border-[var(--border-subtle)] bg-[var(--surface-base)] p-2.5 text-[var(--text-xs)] text-[var(--fg-muted)]">
      {!rbac.bound && (
        <div className="mb-1.5 flex flex-wrap items-center gap-2">
          <Badge intent="warning" size="xs">Not bound in this file</Badge>
          {rbac.fullRiskSeverity && (
            <span className="break-words text-[var(--fg)]">
              Would be {rbac.fullRiskSeverity} if bound.
            </span>
          )}
        </div>
      )}
      <dl className="grid grid-cols-1 gap-y-1.5 sm:grid-cols-[7rem_1fr] sm:gap-x-3">
        <dt className="font-medium text-[var(--fg-subtle)]">Who</dt>
        <dd className="min-w-0 break-all text-[var(--fg)]">{whoText}</dd>

        <dt className="font-medium text-[var(--fg-subtle)]">Binding</dt>
        <dd className="min-w-0 break-all text-[var(--fg)]">{bindingText}</dd>

        <dt className="font-medium text-[var(--fg-subtle)]">Role</dt>
        <dd className="min-w-0 break-all text-[var(--fg)]">
          <span>{rbac.role || "Unknown role"}</span>
          {rbac.roleSource && (
            <span className="ml-1.5 break-words text-[var(--fg-muted)]">
              ({rbacRoleSourceText(rbac.roleSource)})
            </span>
          )}
        </dd>

        <dt className="font-medium text-[var(--fg-subtle)]">Scope</dt>
        <dd className="min-w-0 break-words text-[var(--fg)]">{rbacScopeText(rbac.scope)}</dd>

        <dt className="font-medium text-[var(--fg-subtle)]">Rule</dt>
        <dd className="min-w-0 text-[var(--fg)]">
          {roleMissing ? (
            <span className="break-words text-[var(--status-warning)]">
              Unknown — the referenced role was not included in this file.
            </span>
          ) : rbac.rules.length > 0 ? (
            <ul className="space-y-0.5 font-mono text-[11px]">
              {rbac.rules.map((rule, i) => (
                <li key={i} className="break-all">{rule}</li>
              ))}
            </ul>
          ) : (
            <span className="text-[var(--fg-muted)]">No rule text recorded</span>
          )}
        </dd>

        {rbac.aggregationSelectors.length > 0 && (
          <>
            <dt className="font-medium text-[var(--fg-subtle)]">Selectors</dt>
            <dd className="min-w-0 text-[var(--fg)]">
              <ul className="space-y-0.5 font-mono text-[11px]">
                {rbac.aggregationSelectors.map((sel, i) => (
                  <li key={i} className="break-all">{sel}</li>
                ))}
              </ul>
            </dd>
          </>
        )}
      </dl>
    </div>
  );
}
