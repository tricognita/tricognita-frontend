"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import useSWR from "swr";
import {
  AuthorizingState, Button, Card, CardBody, DataTable, DateTime, EmptyState, ErrorState, NotAuthorizedState, PageHeader, Section, VStack,
} from "@/lib/ui";
import type { Column } from "@/lib/ui/DataTable";
import { roleMayCallApi } from "@/lib/api-authz";
import { isDeniedError } from "@/lib/api/client";
import {
  componentsPath, fetchComponents, fetchSboms, formatLabel, MATCH_LABEL, submitSbom, vulnerabilityNote, type Sbom, type SbomComponent,
} from "@/lib/api/sboms";
import { useSession } from "@/lib/use-session";
import { SeverityText } from "../../findings/FindingState";
import { CodeTabs } from "../CodeTabs";

const TITLE = "Software components";
const DESCRIPTION = "The packages your software is made of, from the bills of materials and lock files you add.";
const MUTED = "text-[var(--text-xs)] text-[var(--fg-muted)]";
const INPUT = "rounded-[var(--radius-tight)] border border-[var(--border)] bg-transparent px-2 py-1 text-[var(--text-xs)] text-[var(--fg)]";
const once = { revalidateOnFocus: false, shouldRetryOnError: false };

export function ComponentsScreen() {
  const { role, isLoading } = useSession();
  if (isLoading) return <AuthorizingState />;
  if (!roleMayCallApi(role, "/api/code/components", "GET")) {
    return (
      <VStack gap="lg">
        <PageHeader title={TITLE} description={DESCRIPTION} />
        <NotAuthorizedState subject="software components" askWho="an administrator" />
      </VStack>
    );
  }
  return <Components mayAdd={roleMayCallApi(role, "/api/code/sboms", "POST")} />;
}

const componentColumns: Column<SbomComponent>[] = [
  {
    id: "name",
    header: "Component",
    mobile: "title",
    cell: (c) => (
      <VStack gap="xs" className="min-w-0">
        <span className="break-all text-[var(--text-sm)] font-medium text-[var(--fg)]">{c.name}</span>
        <span className={MUTED}>{c.ecosystem || c.type}</span>
      </VStack>
    ),
  },
  { id: "version", header: "Version", mobile: "supporting", cell: (c) => <span className="break-all">{c.version || "Not stated"}</span> },
  { id: "in", header: "Used in", mobile: "supporting", cell: (c) => <span className="break-all">{c.sbom_name}</span> },
  { id: "license", header: "Licence", mobile: "supporting", cell: (c) => <span className="break-words">{c.license || "Not stated"}</span> },
  {
    id: "vulnerabilities",
    header: "Matching vulnerabilities",
    mobile: "supporting",
    cell: (c) =>
      c.vulnerabilities.length === 0 ? (
        <span className={MUTED}>No match</span>
      ) : (
        <ul className="space-y-1 text-[var(--text-xs)]">
          {c.vulnerabilities.map((v) => (
            <li key={`${v.finding_id}|${v.version}`} className="break-words">
              <Link href={`/dashboard/findings/${v.finding_id}`} className="font-medium underline">{v.id}</Link>{" "}
              <SeverityText severity={v.severity} /> · {MATCH_LABEL[v.match] ?? "version not known"}
              {v.match === "other_version" && ` (${v.version})`}
              {v.fixed_in && ` · fixed in ${v.fixed_in}`}
            </li>
          ))}
        </ul>
      ),
  },
];

function Components({ mayAdd }: { mayAdd: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const q = params.get("q") ?? "";
  const sbom = params.get("sbom") ?? "";
  const vulnerable = params.get("vulnerable") === "1";
  const offset = Math.max(0, Number(params.get("offset")) || 0);
  const documents = useSWR("code-sboms", fetchSboms, once);
  const path = componentsPath({ q, sbom, vulnerable, offset });
  const list = useSWR(path, fetchComponents, { ...once, keepPreviousData: true });

  const set = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params.toString());
    next.delete("offset");
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
  };

  const documentColumns: Column<Sbom>[] = [
    {
      id: "name",
      header: "Describes",
      mobile: "title",
      cell: (s) => (
        <VStack gap="xs" className="min-w-0">
          <span className="break-all text-[var(--text-sm)] font-medium text-[var(--fg)]">{s.name}</span>
          <span className={`break-all ${MUTED}`}>{formatLabel(s)} · {s.created_by}</span>
          {s.notes.map((n) => <span key={n} className={`break-words ${MUTED}`}>{n}</span>)}
        </VStack>
      ),
    },
    {
      id: "components",
      header: "Components",
      mobile: "supporting",
      cell: (s) => (
        <span className="text-[var(--text-xs)]">
          {s.components}{s.unread > 0 && ` · ${s.unread} entries could not be read`}
        </span>
      ),
    },
    { id: "when", header: "Added", mobile: "supporting", cell: (s) => <DateTime value={s.created_at} variant="relative" /> },
    {
      id: "actions",
      header: "Actions",
      mobile: "supporting",
      cell: (s) => (
        <span className="flex flex-wrap gap-3 text-[var(--text-xs)]">
          <button type="button" className="underline" onClick={() => set({ sbom: s.id, q: "", vulnerable: "" })} aria-label={`Show the components of ${s.name}`}>Show</button>
          <Link className="underline" href={`/dashboard/code-security/sboms/${s.id}`} aria-label={`Show the licences of ${s.name}`}>Licences</Link>
          <a className="underline" href={`/api/code/sboms/${s.id}/export?format=cyclonedx`} download aria-label={`Download ${s.name} as CycloneDX`}>CycloneDX</a>
          <a className="underline" href={`/api/code/sboms/${s.id}/export?format=spdx`} download aria-label={`Download ${s.name} as SPDX`}>SPDX</a>
        </span>
      ),
    },
  ];

  const filtered = q !== "" || sbom !== "" || vulnerable;
  const chosen = documents.data?.sboms.find((s) => s.id === sbom);
  return (
    <VStack gap="lg">
      <PageHeader title={TITLE} description={DESCRIPTION} />
      <CodeTabs active="components" />
      {mayAdd ? (
        <AddPanel onAdded={() => { void documents.mutate(); void list.mutate(); }} />
      ) : (
        <p className={MUTED}>Your role can read components. Ask an administrator or a security operator to add files.</p>
      )}

      <Section title="Components" spacing="sm">
        <form
          role="search"
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            set({ q: String(new FormData(e.currentTarget).get("q") ?? "").trim() });
          }}
        >
          <input key={q} name="q" type="search" defaultValue={q} maxLength={200} placeholder="Name or package address" aria-label="Search components" className={INPUT} />
          <Button type="submit" size="sm" variant="secondary">Search</Button>
          <label className="flex items-center gap-1 text-[var(--text-xs)] text-[var(--fg)]">
            <input type="checkbox" checked={vulnerable} onChange={(e) => set({ vulnerable: e.target.checked ? "1" : "" })} />
            Only with a matching vulnerability
          </label>
          {filtered && <Button type="button" size="sm" variant="ghost" onClick={() => set({ q: "", sbom: "", vulnerable: "" })}>Clear</Button>}
        </form>
        <p className={MUTED}>
          {sbom ? `Showing one file${chosen ? `: ${chosen.name}` : ""}.` : "Showing the newest file of each name."}
          {list.data && ` ${vulnerabilityNote(list.data.vulnerability_data)}`}
        </p>
        {isDeniedError(list.error) ? (
          <ErrorState title="You do not have access to components" description="Your account is not allowed to see this. Ask an administrator if you need it." />
        ) : list.error ? (
          <ErrorState
            title="We could not load your components"
            description="The request did not complete, so this is not an empty list."
            detail={list.error instanceof Error ? list.error.message : undefined}
            action={<Button variant="secondary" size="sm" onClick={() => void list.mutate()}>Try again</Button>}
          />
        ) : (
          <>
            <DataTable
              caption="Software components"
              rows={list.data?.components ?? []}
              columns={componentColumns}
              getRowKey={(c) => `${c.sbom_id}|${c.name}|${c.version}|${c.purl}|${c.type}|${c.license}`}
              loading={list.isLoading}
              empty={
                <EmptyState
                  variant="bordered"
                  title={filtered ? "No component matches" : "No components yet"}
                  description={filtered ? "Only the files you added are searched." : "Add a bill of materials or a lock file to see what your software is made of."}
                />
              }
            />
            {list.data && list.data.total > list.data.components.length && (
              <div className="flex flex-wrap items-center gap-2 text-[var(--text-xs)] text-[var(--fg-muted)]">
                <span>{offset + 1} to {offset + list.data.components.length} of {list.data.total}</span>
                <Button size="sm" variant="ghost" disabled={offset === 0} onClick={() => set({ offset: offset > 100 ? String(offset - 100) : "" })}>Previous</Button>
                <Button size="sm" variant="ghost" disabled={!list.data.more} onClick={() => set({ offset: String(offset + 100) })}>Next</Button>
              </div>
            )}
          </>
        )}
      </Section>

      <Section title="Files" spacing="sm">
        {documents.error ? (
          <ErrorState
            title="We could not load your files"
            description="The request did not complete, so this is not an empty list."
            detail={documents.error instanceof Error ? documents.error.message : undefined}
            action={<Button variant="secondary" size="sm" onClick={() => void documents.mutate()}>Try again</Button>}
          />
        ) : (
          <>
            <DataTable
              caption="Bills of materials and lock files"
              rows={documents.data?.sboms ?? []}
              columns={documentColumns}
              getRowKey={(s) => s.id}
              loading={documents.isLoading}
              empty={<EmptyState variant="bordered" title="No files yet" description="Nothing has been added." />}
            />
            {documents.data?.more && <p className={MUTED}>Only the newest {documents.data.sboms.length} files are listed.</p>}
          </>
        )}
      </Section>
    </VStack>
  );
}

function AddPanel({ onAdded }: { onAdded: () => void }) {
  const [file, setFile] = React.useState<File | null>(null);
  const [name, setName] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState<{ error: boolean; text: string } | null>(null);
  const form = React.useRef<HTMLFormElement>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!file || !name.trim() || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const s = await submitSbom(name.trim(), file);
      setMessage({ error: false, text: `Added ${s.components} components of ${s.name}.${s.unread > 0 ? ` ${s.unread} entries could not be read.` : ""}` });
      form.current?.reset();
      setFile(null);
      setName("");
      onAdded();
    } catch (cause) {
      setMessage({ error: true, text: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardBody>
        <form ref={form} onSubmit={submit} aria-busy={busy}>
          <VStack gap="sm">
            <h2 className="text-[var(--text-sm)] font-medium text-[var(--fg)]">Add a bill of materials</h2>
            <p id="sbom-help" className={MUTED}>
              CycloneDX 1.x or SPDX 2.x in JSON, or a package-lock.json, go.mod or requirements.txt from which we make one. Up to 1 MB, or one file in
              a zip file. A new file with the same name replaces the older one in the search.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <input
                aria-label="What the file describes" placeholder="Image or repository name" value={name} maxLength={200} required disabled={busy}
                onChange={(e) => setName(e.target.value)} className={INPUT}
              />
              <input
                type="file" aria-label="Bill of materials or lock file" aria-describedby="sbom-help" disabled={busy}
                onChange={(e) => { setFile(e.target.files?.[0] ?? null); setMessage(null); }}
                className="max-w-full text-[var(--text-xs)] text-[var(--fg)]"
              />
              <Button type="submit" size="sm" disabled={!file || !name.trim() || busy}>{busy ? "Adding…" : "Add"}</Button>
            </div>
            {message && <p role={message.error ? "alert" : "status"} className="break-words text-[var(--text-xs)] text-[var(--fg)]">{message.text}</p>}
          </VStack>
        </form>
      </CardBody>
    </Card>
  );
}
