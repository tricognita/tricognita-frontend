"use client";

import { useEffect, useState } from "react";
import { Button, Card, ConfirmDangerous, Section, Skeleton, VStack } from "@/lib/ui";
import { ApiError, apiGet, apiSend } from "@/lib/api/client";
import { parseRoleMapping, parseSsoConfig, ssoPayload, ssoSaveError, type SsoForm, type SsoSettings } from "@/lib/api/sso";

const INPUT =
  "w-full rounded border border-[var(--border,var(--sage-soft))] bg-transparent px-3 py-2 text-[var(--text-sm)] text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)]";
const HINT = "text-[var(--text-xs)] text-[var(--fg-muted)]";
const WHAT = "setting up single sign-on";

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-[var(--text-sm)] font-medium text-[var(--fg)]">{label}</label>
      {children}
      {hint && <p id={`${id}-hint`} className={`mt-1 ${HINT}`}>{hint}</p>}
    </div>
  );
}

function Check({ id, label, warning, checked, onChange }: { id: string; label: string; warning?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex gap-2">
      <input id={id} type="checkbox" className="mt-1" checked={checked} onChange={(e) => onChange(e.target.checked)} aria-describedby={warning ? `${id}-warning` : undefined} />
      <div>
        <label htmlFor={id} className="text-[var(--text-sm)] text-[var(--fg)]">{label}</label>
        {warning && <p id={`${id}-warning`} className="text-[var(--text-xs)] text-amber-300">Warning: {warning}</p>}
      </div>
    </div>
  );
}

/** The organisation's own identity provider (OIDC). Administrators only; the API enforces it. */
export function SsoSettingsSection() {
  const [settings, setSettings] = useState<SsoSettings | null>(null);
  const [form, setForm] = useState<SsoForm | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [requiring, setRequiring] = useState(false);
  const [reload, setReload] = useState(0);

  function show(body: unknown) {
    const next = parseSsoConfig(body);
    setSettings(next);
    setForm(next.form);
  }

  useEffect(() => {
    const abort = new AbortController();
    apiGet<unknown>("/api/sso/config", "the single sign-on settings", { signal: abort.signal })
      .then(show)
      .catch((e) => { if (!abort.signal.aborted) setError(ssoSaveError(e)); });
    return () => abort.abort();
  }, [reload]);

  const set = <K extends keyof SsoForm>(key: K, value: SsoForm[K]) => setForm((f) => (f ? { ...f, [key]: value } : f));

  async function change(run: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      show(await run());
      setNotice(done);
    } catch (e) {
      setError(ssoSaveError(e));
    } finally {
      setBusy(false);
      setRemoving(false);
      setRequiring(false);
    }
  }

  function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    const mapping = parseRoleMapping(form.roleMapping);
    if (!mapping) {
      setNotice(null);
      setError(ssoSaveError(new ApiError(400, "", "invalid_role_mapping")));
      return;
    }
    void change(() => apiSend("PUT", "/api/sso/config", WHAT, ssoPayload(form, mapping)), "Single sign-on settings saved.");
  }

  // Requiring single sign-on ends every session, this one too.
  async function requireSso() {
    setBusy(true);
    setError(null);
    try {
      await apiSend("PATCH", "/api/sso/config", WHAT, { sso_only: true });
      // The session is already void; without clearing its cookie the sign-in page would send the browser back here.
      await fetch("/api/auth/logout", { method: "POST" }).catch(() => null);
      window.location.assign("/login");
    } catch (e) {
      setError(ssoSaveError(e));
      setBusy(false);
      setRequiring(false);
    }
  }

  async function copyRedirect() {
    try {
      await navigator.clipboard.writeText(settings?.redirectUri ?? "");
      setNotice("Redirect address copied.");
    } catch {
      setNotice("Copy did not work: select the address and copy it.");
    }
  }

  return (
    <Section
      eyebrow="Sign-in"
      title="Single sign-on"
      description="Let members sign in through your identity provider (OpenID Connect). Only people who already have an account can sign in this way: it does not create accounts."
      spacing="sm"
    >
      <Card>
        <VStack gap="sm">
          <div aria-live="polite">
            {error && <p role="alert" className="text-[var(--text-xs)] text-[var(--fg)]">{error}</p>}
            {notice && <p className={HINT}>{notice}</p>}
          </div>
          {settings?.organisationName && (
            <p className={HINT}>
              At sign-in, members choose Sign in with SSO and type this organisation name:{" "}
              <strong className="select-all font-mono text-[var(--fg)]">{settings.organisationName}</strong>
            </p>
          )}
          {!form || !settings ? (
            error ? (
              <div><Button size="sm" variant="secondary" onClick={() => { setError(null); setReload((n) => n + 1); }}>Try again</Button></div>
            ) : (
              <Skeleton className="h-24 w-full" />
            )
          ) : (
            <form onSubmit={save} className="space-y-4" noValidate>
              <Field id="sso-redirect" label="Redirect address" hint="Register this address at your identity provider.">
                <div className="flex gap-2">
                  <input id="sso-redirect" className={INPUT} readOnly value={settings.redirectUri} onFocus={(e) => e.target.select()} aria-describedby="sso-redirect-hint" />
                  <Button size="sm" variant="secondary" type="button" onClick={() => void copyRedirect()}>Copy</Button>
                </div>
              </Field>
              <Field id="sso-issuer" label="Issuer address" hint="Saving a different issuer or client ID makes everyone link their account again at their next sign-in.">
                <input id="sso-issuer" type="url" className={INPUT} autoComplete="off" value={form.issuer} onChange={(e) => set("issuer", e.target.value)} aria-describedby="sso-issuer-hint" />
              </Field>
              <Field id="sso-client" label="Client ID">
                <input id="sso-client" className={INPUT} autoComplete="off" value={form.clientId} onChange={(e) => set("clientId", e.target.value)} />
              </Field>
              <Field id="sso-secret" label="Client secret" hint="The secret cannot be read back. Leave empty to keep the stored one.">
                <input
                  id="sso-secret"
                  type="password"
                  className={INPUT}
                  autoComplete="new-password"
                  placeholder={settings.secretStored ? "A secret is stored" : ""}
                  value={form.clientSecret}
                  onChange={(e) => set("clientSecret", e.target.value)}
                  aria-describedby="sso-secret-hint"
                />
              </Field>
              <Field id="sso-domains" label="Email domains" hint="Separate several with commas. They only limit which addresses of existing users may sign in.">
                <input id="sso-domains" className={INPUT} autoComplete="off" value={form.domains} onChange={(e) => set("domains", e.target.value)} aria-describedby="sso-domains-hint" />
              </Field>
              <Field id="sso-claim" label="Group claim (optional)" hint="The claim that lists a person's groups. Empty means groups.">
                <input id="sso-claim" className={INPUT} autoComplete="off" value={form.groupClaim} onChange={(e) => set("groupClaim", e.target.value)} aria-describedby="sso-claim-hint" />
              </Field>
              <Field
                id="sso-mapping"
                label="Role mapping (optional)"
                hint="One per line: group name = ADMIN, SECOPS, AUDITOR or VIEWER. A matching group changes the person's role when they sign in. Removing someone from all mapped groups does not lower their role: change it under Users."
              >
                <textarea id="sso-mapping" rows={3} className={INPUT} value={form.roleMapping} onChange={(e) => set("roleMapping", e.target.value)} aria-describedby="sso-mapping-hint" />
              </Field>
              <Check
                id="sso-trust-mfa"
                label="Trust two-step verification done by the identity provider"
                warning="people whose provider reports a second factor are not asked for their Tricognita code. Turn this on only if your provider enforces it."
                checked={form.trustIdpMfa}
                onChange={(v) => set("trustIdpMfa", v)}
              />
              <Check
                id="sso-unverified"
                label="Accept email addresses the provider does not mark as verified"
                warning="if people can set their own email address at your provider, one of them could sign in as someone else. Some providers never send the mark."
                checked={form.allowUnverifiedEmail}
                onChange={(v) => set("allowUnverifiedEmail", v)}
              />
              <Check id="sso-enabled" label="Single sign-on is on" checked={form.enabled} onChange={(v) => set("enabled", v)} />
              <div className="flex flex-wrap gap-2">
                <Button size="sm" type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
                {settings.configured && (
                  <Button size="sm" variant="danger" type="button" disabled={busy} onClick={() => setRemoving(true)}>Remove</Button>
                )}
              </div>
            </form>
          )}
        </VStack>
      </Card>
      {settings?.configured && (
        <Card>
          <VStack gap="sm">
            <h3 className="text-[var(--text-sm)] font-medium text-[var(--fg)]">Require single sign-on</h3>
            {settings.ssoOnly ? (
              <>
                <p className={HINT}>On. Passwords, password resets and password links are refused for every member.</p>
                {settings.adminPasswordsUntil && (
                  <p role="status" className="text-[var(--text-xs)] text-amber-300">
                    Emergency access is open: administrators can use passwords until {new Date(settings.adminPasswordsUntil).toLocaleString()}.
                  </p>
                )}
                <div>
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => void change(() => apiSend("PATCH", "/api/sso/config", WHAT, { sso_only: false }), "Passwords are allowed again.")}>
                    Allow passwords again
                  </Button>
                </div>
              </>
            ) : (
              <>
                <p id="sso-only-hint" className={HINT}>
                  {settings.ssoOnlyReady
                    ? "Off. Members can use a password or single sign-on. If your identity provider stops working while this is on, only Tricognita support can open emergency access."
                    : "Off. To turn this on, an administrator must first sign in through single sign-on with the current settings."}
                </p>
                <div>
                  <Button size="sm" variant="secondary" disabled={busy || !settings.ssoOnlyReady} aria-describedby="sso-only-hint" onClick={() => setRequiring(true)}>
                    Require single sign-on
                  </Button>
                </div>
              </>
            )}
          </VStack>
        </Card>
      )}
      <ConfirmDangerous
        open={requiring}
        onClose={() => setRequiring(false)}
        onConfirm={() => void requireSso()}
        title="Require single sign-on?"
        description="Passwords stop working for every member and everyone is signed out now, including you. You then sign in through your identity provider."
        confirmPhrase="REQUIRE"
        confirmLabel="Require single sign-on"
        loading={busy}
      />
      <ConfirmDangerous
        open={removing}
        onClose={() => setRemoving(false)}
        onConfirm={() => change(() => apiSend("DELETE", "/api/sso/config", WHAT), "Single sign-on removed.")}
        title="Remove single sign-on?"
        description="Members can no longer sign in through your identity provider, and the stored settings and secret are deleted."
        confirmPhrase="REMOVE"
        confirmLabel="Remove"
        loading={busy}
      />
    </Section>
  );
}
