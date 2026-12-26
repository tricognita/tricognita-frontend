"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import {
  AuthorizingState, Button, Card, CardBody, DataTable, DateTime, EmptyState, ErrorState, NotAuthorizedState, PageHeader, Section, VStack,
} from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { roleMayCallApi } from "@/lib/api-authz";
import { isDeniedError } from "@/lib/api/client";
import {
  checkLabel, checkRunners, completeConnect, connectReturn, disconnect, fetchGitHub, fetchPullRequests, githubError, mayOverride, overrideCheck,
  savePolicy, startConnect, type GitHubInstallation, type GitHubOverview, type PullRequestCheck,
} from "@/lib/api/code-github";
import { useSession } from "@/lib/use-session";
import { CodeTabs } from "../CodeTabs";

const TITLE = "GitHub pull requests";
const DESCRIPTION = "Changes are checked before they are merged. Only problems that a change brings in are reported on the pull request.";
const HERE = "/dashboard/code-security/github";
const MUTED = "text-[var(--text-xs)] text-[var(--fg-muted)]";
const INPUT = "rounded-[var(--radius-tight)] border border-[var(--border)] bg-transparent px-2 py-1 text-[var(--text-xs)] text-[var(--fg)]";
const once = { revalidateOnFocus: false, shouldRetryOnError: false };

export function GitHubScreen() {
  const { role, isLoading } = useSession();
  if (isLoading) return <AuthorizingState />;
  if (!roleMayCallApi(role, "/api/code/github", "GET")) {
    return (
      <VStack gap="lg">
        <PageHeader title={TITLE} description={DESCRIPTION} />
        <NotAuthorizedState subject="pull request checks" askWho="an administrator" />
      </VStack>
    );
  }
  return <GitHub admin={roleMayCallApi(role, "/api/code/github/policy", "PUT")} />;
}

function LoadError({ error, what, retry }: { error: unknown; what: string; retry: () => void }) {
  return isDeniedError(error) ? (
    <ErrorState title={`You do not have access to ${what}`} description="Your account is not allowed to see this. Ask an administrator if you need it." />
  ) : (
    <ErrorState
      title={`We could not load ${what}`}
      description="The request did not complete, so nothing is known about it right now."
      action={<Button variant="secondary" size="sm" onClick={retry}>Try again</Button>}
    />
  );
}

/** One change at a time, with its result in words. */
function useAction() {
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<React.ReactNode>(null);
  const run = async (work: () => Promise<React.ReactNode>) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      setDone(await work());
      return true;
    } catch (e) {
      setError(githubError(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const message = error ? (
    <p role="alert" className="text-[var(--text-xs)] text-[var(--status-danger)]">{error}</p>
  ) : done ? (
    <p role="status" className={MUTED}>{done}</p>
  ) : null;
  return { busy, run, message };
}

function GitHub({ admin }: { admin: boolean }) {
  const overview = useSWR("code-github", fetchGitHub, once);
  const pulls = useSWR("code-github-pulls", fetchPullRequests, once);
  const d = overview.data;
  return (
    <VStack gap="lg">
      <PageHeader title={TITLE} description={DESCRIPTION} />
      <CodeTabs active="github" />
      {!admin && <p className={MUTED}>Your role can read this page. An administrator connects GitHub and sets the merge policy.</p>}
      {overview.error ? (
        <LoadError error={overview.error} what="the GitHub connection" retry={() => void overview.mutate()} />
      ) : !d ? (
        <p role="status" className={MUTED}>Loading the GitHub connection…</p>
      ) : (
        <>
          <Connection data={d} admin={admin} onChange={() => void overview.mutate()} />
          <Policy key={d.policy.version} data={d} admin={admin} onChange={() => overview.mutate()} />
        </>
      )}
      <Section title="Checked pull requests" spacing="sm">
        {pulls.error ? (
          <LoadError error={pulls.error} what="the pull requests" retry={() => void pulls.mutate()} />
        ) : (
          <Pulls rows={pulls.data?.pull_requests ?? []} loading={pulls.isLoading} more={pulls.data?.more ?? false} admin={admin} onChange={() => void pulls.mutate()} />
        )}
      </Section>
    </VStack>
  );
}

function Connection({ data, admin, onChange }: { data: GitHubOverview; admin: boolean; onChange: () => void }) {
  const router = useRouter();
  const params = useSearchParams();
  const back = connectReturn(new URLSearchParams(params.toString()));
  const { busy, run, message } = useAction();
  const [removing, setRemoving] = React.useState<number | null>(null);

  const finish = () => run(async () => {
    try {
      const { account } = await completeConnect(back!.state, back!.code, back!.installation);
      return `${account} is connected. New pull requests are checked from now on.`;
    } finally {
      router.replace(HERE, { scroll: false }); // the code works once
      onChange();
    }
  });

  const columns: Column<GitHubInstallation>[] = [
    {
      id: "account",
      header: "GitHub account",
      mobile: "title",
      cell: (i) => (
        <VStack gap="xs" className="min-w-0">
          <span className="break-all text-[var(--text-sm)] font-medium text-[var(--fg)]">{i.account}</span>
          <span className={MUTED}>{i.type === "Organization" ? "Organisation" : "Personal account"}</span>
        </VStack>
      ),
    },
    { id: "status", header: "State", mobile: "supporting", cell: (i) => (i.status === "active" ? "Connected" : "Suspended on GitHub: nothing is checked") },
    { id: "when", header: "Connected", mobile: "supporting", cell: (i) => <span><DateTime value={i.created_at} variant="relative" /> by {i.created_by}</span> },
  ];
  if (admin && data.configured) {
    columns.push({
      id: "actions",
      header: "Actions",
      mobile: "supporting",
      cell: (i) => (
        <span className="flex flex-wrap gap-2">
          {i.type === "Organization" && i.status === "active" && (
            <Button size="sm" variant="secondary" disabled={busy} aria-label={`Check the runners of ${i.account}`}
              onClick={() => void run(async () => {
                const scan = await checkRunners(i.id);
                return <>The runners of {i.account} were checked. <Link className="underline" href={`/dashboard/code-security/${scan.id}`}>See the result</Link></>;
              })}
            >
              Check runners
            </Button>
          )}
          {removing === i.id ? (
            <>
              <Button size="sm" variant="secondary" disabled={busy} aria-label={`Confirm: disconnect ${i.account}`}
                onClick={() => void run(async () => {
                  await disconnect(i.id);
                  setRemoving(null);
                  onChange();
                  return `${i.account} is disconnected. The app stays installed on GitHub until you remove it there.`;
                })}
              >
                Yes, disconnect
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setRemoving(null)}>Keep</Button>
            </>
          ) : (
            <Button size="sm" variant="ghost" disabled={busy} aria-label={`Disconnect ${i.account}`} onClick={() => setRemoving(i.id)}>Disconnect</Button>
          )}
        </span>
      ),
    });
  }

  return (
    <Section title="Connection" spacing="sm">
      {!data.configured && (
        <EmptyState variant="bordered" title="Not available on this deployment yet" description="The GitHub app of this deployment is not set up, so no pull request is checked." />
      )}
      {data.configured && admin && back && (
        <Card>
          <CardBody>
            <VStack gap="sm">
              <p className="text-[var(--text-sm)] text-[var(--fg)]">GitHub sent you back. Finish to connect this installation to your organisation.</p>
              <div><Button size="sm" disabled={busy} onClick={() => void finish()}>{busy ? "Connecting…" : "Finish connecting"}</Button></div>
            </VStack>
          </CardBody>
        </Card>
      )}
      {(data.configured || data.installations.length > 0) && (
        <DataTable
          caption="Connected GitHub accounts"
          rows={data.installations}
          columns={columns}
          getRowKey={(i) => String(i.id)}
          empty={<EmptyState variant="bordered" title="No GitHub account is connected" description="No pull request is checked until an administrator connects one." />}
        />
      )}
      {message}
      {data.configured && admin && !back && (
        <div>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run(async () => { window.location.assign(await startConnect()); return "Opening GitHub…"; })}>
            Connect GitHub
          </Button>
        </div>
      )}
    </Section>
  );
}

const SEVERITIES = [["", "No severity"], ["CRITICAL", "Critical"], ["HIGH", "High and above"], ["MEDIUM", "Medium and above"], ["LOW", "Low and above"]] as const;

function Policy({ data, admin, onChange }: { data: GitHubOverview; admin: boolean; onChange: () => Promise<unknown> }) {
  const p = data.policy;
  const [enabled, setEnabled] = React.useState(p.enabled);
  const [severity, setSeverity] = React.useState(p.min_severity ?? "");
  const [rules, setRules] = React.useState<string[]>(p.rules);
  const { busy, run, message } = useAction();
  const save = () => run(async () => {
    try {
      await savePolicy({ version: p.version, enabled, min_severity: severity || null, rules });
      return "The policy is saved. It applies to pull requests that are checked from now on.";
    } finally {
      await onChange();
    }
  });
  return (
    <Section title="Merge policy" spacing="sm">
      <p className={MUTED}>
        {p.enabled ? "The policy is on." : "The policy is off: checks only inform."}
        {p.updated_at && <> Changed <DateTime value={p.updated_at} variant="relative" /> by {p.updated_by}.</>}
        {" "}GitHub stops the merge only when the check &quot;Tricognita code security&quot; is a required check in the branch rules of the repository.
        A change that could not be read completely never passes.
      </p>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <fieldset disabled={!admin || busy} className="space-y-3">
          <legend className="sr-only">Merge policy</legend>
          <label className="flex items-center gap-2 text-[var(--text-xs)] text-[var(--fg)]">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            Block pull requests that bring in new problems
          </label>
          <label className="flex flex-wrap items-center gap-2 text-[var(--text-xs)] text-[var(--fg)]">
            Block by severity
            <select className={INPUT} value={severity} onChange={(e) => setSeverity(e.target.value)}>
              {SEVERITIES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
          </label>
          <details>
            <summary className="cursor-pointer text-[var(--text-xs)] text-[var(--fg)]">Always block these rules ({rules.length} chosen)</summary>
            <ul className="mt-2 max-h-72 space-y-1 overflow-y-auto">
              {data.rules.map((r) => (
                <li key={r.id}>
                  <label className="flex items-start gap-2 text-[var(--text-xs)] text-[var(--fg)]">
                    <input type="checkbox" checked={rules.includes(r.id)} onChange={(e) => setRules(e.target.checked ? [...rules, r.id] : rules.filter((x) => x !== r.id))} />
                    <span>{r.title} <span className="text-[var(--fg-muted)]">({r.id}, {r.severity.toLowerCase()})</span></span>
                  </label>
                </li>
              ))}
            </ul>
          </details>
          {admin && <Button type="submit" size="sm" variant="secondary" disabled={busy}>{busy ? "Saving…" : "Save policy"}</Button>}
        </fieldset>
      </form>
      {message}
    </Section>
  );
}

function Pulls({ rows, loading, more, admin, onChange }: { rows: PullRequestCheck[]; loading: boolean; more: boolean; admin: boolean; onChange: () => void }) {
  const [open, setOpen] = React.useState<string | null>(null);
  const { busy, run, message } = useAction();
  const columns: Column<PullRequestCheck>[] = [
    {
      id: "pull",
      header: "Pull request",
      mobile: "title",
      cell: (p) => (
        <VStack gap="xs" className="min-w-0">
          {/^https?:\/\//.test(p.url) ? (
            <a className="break-all text-[var(--text-sm)] font-medium underline" href={p.url} target="_blank" rel="noreferrer">{p.repository} #{p.number}</a>
          ) : (
            <span className="break-all text-[var(--text-sm)] font-medium text-[var(--fg)]">{p.repository} #{p.number}</span>
          )}
          <span className={MUTED}>Commit {p.head_sha.slice(0, 7)}</span>
        </VStack>
      ),
    },
    {
      id: "result",
      header: "Result",
      mobile: "supporting",
      cell: (p) => (
        <VStack gap="xs" className="min-w-0">
          <span className="text-[var(--text-xs)] font-medium text-[var(--fg)]">{checkLabel(p)}</span>
          <span className={`break-words ${MUTED}`}>{p.overridden_by ? `${p.overridden_by}: ${p.override_reason ?? ""}` : p.reason}</span>
        </VStack>
      ),
    },
    {
      id: "problems",
      header: "Problems",
      mobile: "supporting",
      cell: (p) =>
        p.scan_id === null ? (
          <span className={MUTED}>Not known</span>
        ) : (
          <span className="text-[var(--text-xs)]">
            <Link className="underline" href={`/dashboard/code-security/${p.scan_id}`}>{p.introduced ?? 0} new</Link> · {p.existing ?? 0} there before
          </span>
        ),
    },
    { id: "when", header: "Last change", mobile: "supporting", cell: (p) => <DateTime value={p.updated_at} variant="relative" /> },
  ];
  if (admin) {
    columns.push({
      id: "actions",
      header: "Actions",
      mobile: "supporting",
      cell: (p) =>
        !mayOverride(p) ? null : open === p.id ? (
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              const reason = String(new FormData(e.currentTarget).get("reason") ?? "").trim();
              void run(async () => {
                await overrideCheck(p.id, reason);
                setOpen(null);
                onChange();
                return `${p.repository} #${p.number} is let through for this commit. A new commit is checked again.`;
              });
            }}
          >
            <textarea name="reason" required minLength={10} maxLength={500} rows={2} aria-label={`Reason to let ${p.repository} #${p.number} through`} placeholder="Reason (kept in the audit log)" className={`${INPUT} w-full`} />
            <span className="flex gap-2">
              <Button type="submit" size="sm" variant="secondary" disabled={busy}>Let through</Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(null)}>Cancel</Button>
            </span>
          </form>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setOpen(p.id)} aria-label={`Let ${p.repository} #${p.number} through`}>Let through</Button>
        ),
    });
  }
  return (
    <>
      <DataTable
        caption="Checked pull requests"
        rows={rows}
        columns={columns}
        getRowKey={(p) => p.id}
        loading={loading}
        empty={<EmptyState variant="bordered" title="No pull request was checked yet" description="A pull request appears here when it is opened or changed in a connected repository." />}
      />
      {more && <p className={MUTED}>Only the newest {rows.length} are shown.</p>}
      {message}
    </>
  );
}
