"use client";

import * as React from "react";
import useSWR from "swr";
import {
  AuthorizingState,
  Badge,
  Button,
  DataTable,
  EmptyState,
  FilterBar,
  FilterChip,
  NotAuthorizedState,
  PageHeader,
  Section,
  VStack,
} from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { roleMayCallApi } from "@/lib/api-authz";
import { isAbortError } from "@/lib/api/client";
import {
  CODE_RULE_PARITY_PATH,
  fetchCodeRuleParity,
  filterRuleParity,
  formatParityReason,
  ruleCloudChecks,
  ruleParityStatus,
  ruleParitySummary,
  type CodeRuleParityEntry,
  type CodeRuleParityResponse,
  type RuleParityStatus,
} from "@/lib/api/code-rule-parity";
import { customRoleAllows } from "@/lib/custom-roles";
import type { Query } from "@/lib/data";
import { isNotImplemented } from "@/lib/data/types";
import { useSession } from "@/lib/use-session";
import { QueryBoundary } from "../../admin/QueryBoundary";
import { CodeTabs } from "../CodeTabs";

const TITLE = "Rule parity";
const DESCRIPTION = "Which infrastructure-code rules match a check in the running cloud, and which have no cloud check and why.";
const INPUT_CLS =
  "min-w-0 w-full rounded-[var(--radius-tight)] border border-[var(--border-default)] bg-[var(--surface-base)] px-2.5 py-1.5 text-[var(--text-xs)] text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)] sm:max-w-xs";

export function CodeRuleParityScreen() {
  const { role, customRole, isLoading } = useSession();
  const allowed =
    roleMayCallApi(role, CODE_RULE_PARITY_PATH, "GET") &&
    (!customRole || customRoleAllows(role ?? "", customRole, "GET", CODE_RULE_PARITY_PATH));

  const swr = useSWR<CodeRuleParityResponse, Error>(allowed ? CODE_RULE_PARITY_PATH : null, fetchCodeRuleParity, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });

  const error = swr.error && !isAbortError(swr.error) ? swr.error : undefined;
  const query: Query<CodeRuleParityResponse> = {
    data: swr.data,
    isLoading: swr.isLoading,
    error,
    unavailable: isNotImplemented(error),
    refresh: () => {
      void swr.mutate().catch(() => {});
    },
  };

  if (isLoading) return <AuthorizingState />;

  return (
    <VStack gap="lg">
      <PageHeader
        title="Code security"
        description={DESCRIPTION}
        actions={
          allowed && swr.data !== undefined ? (
            <Button variant="ghost" size="sm" onClick={query.refresh}>
              Refresh
            </Button>
          ) : undefined
        }
      />
      <CodeTabs active="rules" />
      {!allowed ? (
        <NotAuthorizedState subject={TITLE.toLowerCase()} askWho="an administrator" />
      ) : (
        <QueryBoundary
          query={query}
          unavailableMessage="Code rule parity is not available from this API yet."
        >
          {(data) => <ParityBody rules={data.rules} />}
        </QueryBoundary>
      )}
    </VStack>
  );
}

const columns: Column<CodeRuleParityEntry>[] = [
  {
    id: "rule",
    header: "Code rule",
    mobile: "title",
    cell: (r) => (
      <VStack gap="xs" className="min-w-0">
        <span className="break-words text-[var(--text-sm)] font-medium text-[var(--fg)]">
          <span className="font-mono">{r.rule_id}</span>: {r.title}
        </span>
        {r.resource_types.length > 0 && (
          <span className="break-all font-mono text-[var(--text-xs)] text-[var(--fg-muted)]">{r.resource_types.join(", ")}</span>
        )}
      </VStack>
    ),
  },
  {
    id: "status",
    header: "Cloud check",
    mobile: "status",
    cell: (r) => {
      const st = ruleParityStatus(r);
      if (st === "matched") return <Badge intent="success" size="xs">Matched</Badge>;
      if (st === "no_cloud_check") return <Badge intent="neutral" size="xs">No cloud check</Badge>;
      return <Badge intent="warning" size="xs">Unknown</Badge>;
    },
  },
  {
    id: "match",
    header: "Running cloud equivalent",
    mobile: "supporting",
    cell: (r) => {
      const st = ruleParityStatus(r);
      if (st === "matched") {
        return (
          <VStack gap="xs" className="min-w-0">
            {ruleCloudChecks(r).map((c) => (
              <span key={c} className="break-all font-mono text-[var(--text-xs)] text-[var(--fg)]">{c}</span>
            ))}
            {r.tricognita_control && r.tricognita_control !== "none" && <span className="break-words text-[var(--text-xs)] text-[var(--fg-muted)]">Control: {r.tricognita_control}</span>}
            {r.cloud_reads_more && <span className="break-words text-[var(--text-xs)] text-[var(--fg-muted)]">The cloud check looks at more settings than the code rule.</span>}
          </VStack>
        );
      }
      return (
        <span className="break-words text-[var(--text-xs)] text-[var(--fg-muted)]">
          {st === "no_cloud_check" ? `None: ${formatParityReason(r.reason)}` : formatParityReason(r.reason)}
        </span>
      );
    },
  },
];

function ParityBody({ rules }: { rules: CodeRuleParityEntry[] }) {
  const [filter, setFilter] = React.useState<"all" | RuleParityStatus>("all");
  const [search, setSearch] = React.useState("");
  const searchId = React.useId();

  if (rules.length === 0) {
    return (
      <EmptyState
        variant="bordered"
        title="No rule parity data listed"
        description="The API returned no infrastructure-code rules. Do not treat this as full cloud coverage."
      />
    );
  }

  const summary = ruleParitySummary(rules);
  const visible = filterRuleParity(rules, filter, search);

  return (
    <Section
      title="Infrastructure-code rules"
      description="Each rule is paired with the running-cloud check for the same setting, or explains why there is none."
    >
      <VStack gap="md">
        <div className="flex flex-col gap-3">
          <FilterBar label="Filter rules">
            <FilterChip active={filter === "all"} count={summary.total} onClick={() => setFilter("all")}>
              All
            </FilterChip>
            <FilterChip active={filter === "matched"} intent="success" count={summary.matched} onClick={() => setFilter("matched")}>
              Cloud check
            </FilterChip>
            <FilterChip active={filter === "no_cloud_check"} count={summary.noCloudCheck} onClick={() => setFilter("no_cloud_check")}>
              No cloud check
            </FilterChip>
            {summary.unknown > 0 && (
              <FilterChip active={filter === "unknown"} intent="warning" count={summary.unknown} onClick={() => setFilter("unknown")}>
                Unknown
              </FilterChip>
            )}
          </FilterBar>
          <div className="flex flex-wrap items-end gap-2">
            <label htmlFor={searchId} className="flex min-w-0 flex-1 flex-col gap-1 sm:max-w-xs">
              <span className="text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]">Search rules</span>
              <input
                id={searchId}
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Rule id, resource, check or reason"
                className={INPUT_CLS}
              />
            </label>
            {(filter !== "all" || search !== "") && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setFilter("all");
                  setSearch("");
                }}
              >
                Clear
              </Button>
            )}
          </div>
        </div>

        <DataTable
          caption="Infrastructure-code rule parity"
          rows={visible}
          columns={columns}
          getRowKey={(r) => r.rule_id}
          empty={
            <EmptyState
              variant="bordered"
              title="No matching rules"
              description="Try clearing the filter or search text."
            />
          }
        />
      </VStack>
    </Section>
  );
}
