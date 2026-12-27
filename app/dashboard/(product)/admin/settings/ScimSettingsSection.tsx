"use client";

import { useEffect, useState } from "react";
import { Button, Card, ConfirmDangerous, DateTime, Section, Skeleton, VStack } from "@/lib/ui";
import { apiGet, apiSend } from "@/lib/api/client";
import { parseNewScimToken, parseScimGroups, parseScimTokens, scimBaseUrl, scimError, scimRoleOptions, type ScimGroup, type ScimToken } from "@/lib/api/scim";

const INPUT =
  "w-full rounded border border-[var(--border,var(--sage-soft))] bg-transparent px-3 py-2 text-[var(--text-sm)] text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]";
const HINT = "text-[var(--text-xs)] text-[var(--fg-muted)]";
const TEXT = "text-[var(--text-sm)] text-[var(--fg)]";
const LABEL = `mb-1 block font-medium ${TEXT}`;
const WHAT = "manage user provisioning";

/** One list from the API: loading (items null), failed, or loaded (possibly empty). */
function useList<T>(path: string, label: string, parse: (body: unknown) => T[]) {
  const [items, setItems] = useState<T[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    apiGet<unknown>(path, label, { signal: abort.signal })
      .then((body) => { setItems(parse(body)); setError(null); })
      .catch((e) => { if (!abort.signal.aborted) { setItems(null); setError(scimError(e)); } });
    return () => abort.abort();
  }, [path, label, parse, reload]);
  return { items, error, refresh: () => { setError(null); setReload((n) => n + 1); } };
}

function ListState({ list, empty }: { list: { items: unknown[] | null; error: string | null; refresh: () => void }; empty: string }) {
  if (list.error) {
    return (
      <div className="space-y-2">
        <p role="alert" className={TEXT}>{list.error}</p>
        <Button size="sm" variant="secondary" onClick={list.refresh}>Try again</Button>
      </div>
    );
  }
  if (!list.items) return <Skeleton className="h-16 w-full" />;
  return list.items.length === 0 ? <p className={HINT}>{empty}</p> : null;
}

/** SCIM provisioning from the organisation's identity provider. Administrators only; the API enforces it. */
export function ScimSettingsSection({ apiBaseUrl }: { apiBaseUrl: string | null }) {
  const tokens = useList<ScimToken>("/api/scim/tokens", "the provisioning tokens", parseScimTokens);
  const groups = useList<ScimGroup>("/api/scim/groups", "the provisioned groups", parseScimGroups);
  const [name, setName] = useState("");
  // Held only here, until dismissed: never stored, put in an address or logged.
  const [newToken, setNewToken] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ScimToken | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [promoting, setPromoting] = useState<ScimGroup | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const baseUrl = scimBaseUrl(apiBaseUrl);

  async function change(run: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await run();
    } catch (e) {
      setError(scimError(e));
    } finally {
      setBusy(false);
      setRevoking(null);
      setPromoting(null);
    }
  }

  function create(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setNotice(null);
      setError("Enter a name for the token.");
      return;
    }
    void change(async () => {
      setNewToken(parseNewScimToken(await apiSend("POST", "/api/scim/tokens", WHAT, { name: name.trim() })));
      setName("");
      setNotice("Token created. Copy it now.");
      tokens.refresh();
    });
  }

  const revoke = (t: ScimToken) =>
    change(async () => {
      await apiSend("DELETE", `/api/scim/tokens/${encodeURIComponent(t.id)}`, WHAT);
      setNotice("Token revoked.");
      tokens.refresh();
    });

  const saveRole = (g: ScimGroup, role: string) =>
    change(async () => {
      await apiSend("PUT", `/api/scim/groups/${encodeURIComponent(g.id)}/role`, WHAT, { role: role || null });
      setDrafts((d) => Object.fromEntries(Object.entries(d).filter(([id]) => id !== g.id)));
      setNotice("Role mapping saved.");
      groups.refresh();
    });

  async function copy(value: string, done: string) {
    setError(null);
    try {
      await navigator.clipboard.writeText(value);
      setNotice(done);
    } catch {
      setNotice("Copy did not work: select the text and copy it.");
    }
  }

  return (
    <Section
      eyebrow="Sign-in"
      title="User provisioning (SCIM)"
      description="Let your identity provider create, update and deactivate accounts (SCIM 2.0)."
      spacing="sm"
    >
      <Card>
        <VStack gap="sm">
          <p className={HINT}>
            Provisioning cannot change email addresses and cannot change administrators it did not create. Deactivating a person ends their sessions.
          </p>
          <div aria-live="polite">
            {error && <p role="alert" className={TEXT}>{error}</p>}
            {notice && <p className={HINT}>{notice}</p>}
          </div>

          {baseUrl ? (
            <div>
              <label htmlFor="scim-base" className={LABEL}>Base address</label>
              <div className="flex gap-2">
                <input id="scim-base" className={INPUT} readOnly value={baseUrl} onFocus={(e) => e.target.select()} aria-describedby="scim-base-hint" />
                <Button size="sm" variant="secondary" type="button" onClick={() => void copy(baseUrl, "Base address copied.")}>Copy</Button>
              </div>
              <p id="scim-base-hint" className={`mt-1 ${HINT}`}>Enter this address at your identity provider, with a token as the bearer token.</p>
            </div>
          ) : (
            <p className={HINT}>
              The public API address is not configured for this deployment, so the base address cannot be shown here. It is the public API address followed by /scim/v2.
            </p>
          )}

          <h3 className={`font-medium ${TEXT}`}>Tokens</h3>
          {newToken && (
            <div className="rounded border border-amber-300/40 p-3">
              <label htmlFor="scim-new-token" className={LABEL}>New token</label>
              <div className="flex gap-2">
                <input id="scim-new-token" className={`${INPUT} font-mono`} readOnly autoComplete="off" value={newToken} onFocus={(e) => e.target.select()} aria-describedby="scim-new-token-hint" />
                <Button size="sm" variant="secondary" type="button" onClick={() => void copy(newToken, "Token copied.")}>Copy</Button>
              </div>
              <p id="scim-new-token-hint" className="mt-1 mb-2 text-[var(--text-xs)] text-amber-300">Copy this token now. It cannot be shown again.</p>
              <Button size="sm" variant="secondary" type="button" onClick={() => { setNewToken(null); setNotice(null); }}>Done</Button>
            </div>
          )}
          <ListState list={tokens} empty="No tokens yet. Create one to connect your identity provider." />
          {tokens.items && tokens.items.length > 0 && (
            <ul className="space-y-2">
              {tokens.items.map((t) => (
                <li key={t.id} className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className={`break-words ${TEXT}`}>{t.name}</p>
                    <p className={HINT}>
                      Created <DateTime value={t.createdAt} /> by {t.createdBy}. Last used <DateTime value={t.lastUsedAt} fallback="never" />.
                      {t.revokedAt && <> Revoked <DateTime value={t.revokedAt} />.</>}
                    </p>
                  </div>
                  {!t.revokedAt && (
                    <Button size="sm" variant="danger" type="button" disabled={busy} onClick={() => setRevoking(t)} aria-label={`Revoke token ${t.name}`}>Revoke</Button>
                  )}
                </li>
              ))}
            </ul>
          )}
          <form onSubmit={create} noValidate>
            <label htmlFor="scim-token-name" className={LABEL}>Name of a new token</label>
            <div className="flex gap-2">
              <input id="scim-token-name" className={INPUT} maxLength={100} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
              <Button size="sm" type="submit" disabled={busy || newToken !== null}>Create token</Button>
            </div>
          </form>

          <h3 className={`font-medium ${TEXT}`}>Groups and roles</h3>
          <p className={HINT}>Choose the role that members of each provisioned group receive.</p>
          <ListState list={groups} empty="Your identity provider has not sent any groups yet." />
          {groups.items && groups.items.length > 0 && (
            <ul className="space-y-2">
              {groups.items.map((g) => {
                const role = drafts[g.id] ?? g.role ?? "";
                const changed = role !== (g.role ?? "");
                return (
                  <li key={g.id} className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <label htmlFor={`scim-group-${g.id}`} className={`break-words ${TEXT}`}>{g.displayName}</label>
                      <p className={HINT}>{g.memberCount === 1 ? "1 member" : `${g.memberCount} members`}</p>
                      {changed && role === "ADMIN" && (
                        <p id={`scim-group-${g.id}-warning`} className="text-[var(--text-xs)] text-amber-300">
                          Warning: members of this group will be able to manage the whole organisation.
                        </p>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <select
                        id={`scim-group-${g.id}`}
                        className={INPUT}
                        value={role}
                        onChange={(e) => setDrafts((d) => ({ ...d, [g.id]: e.target.value }))}
                        aria-describedby={changed && role === "ADMIN" ? `scim-group-${g.id}-warning` : undefined}
                      >
                        <option value="">No role</option>
                        {scimRoleOptions(g.role).map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                      </select>
                      <Button
                        size="sm"
                        variant="secondary"
                        type="button"
                        disabled={busy || !changed}
                        aria-label={`Save role for ${g.displayName}`}
                        onClick={() => (role === "ADMIN" ? setPromoting(g) : void saveRole(g, role))}
                      >
                        Save
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </VStack>
      </Card>
      <ConfirmDangerous
        open={revoking !== null}
        onClose={() => setRevoking(null)}
        onConfirm={() => (revoking ? revoke(revoking) : undefined)}
        title="Revoke this token?"
        description={`Provisioning with the token "${revoking?.name ?? ""}" stops at once. This cannot be undone.`}
        confirmPhrase="REVOKE"
        confirmLabel="Revoke"
        loading={busy}
      />
      <ConfirmDangerous
        open={promoting !== null}
        onClose={() => setPromoting(null)}
        onConfirm={() => (promoting ? saveRole(promoting, "ADMIN") : undefined)}
        title="Map this group to Administrator?"
        description={`Everyone in "${promoting?.displayName ?? ""}", now and later, can manage users, sign-in and the whole organisation.`}
        confirmPhrase="ADMIN"
        confirmLabel="Map to Administrator"
        loading={busy}
      />
    </Section>
  );
}
