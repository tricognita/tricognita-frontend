"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { mutate } from "swr";
import { AuthorizingState, Badge, Button, Card, ConfirmDangerous, ErrorState, Section, Skeleton, VStack } from "@/lib/ui";
import { useSession } from "@/lib/use-session";
import { RecoveryCodes } from "./RecoveryCodes";
import { Sessions } from "./Sessions";
import { normalizeOtpInput, isSubmittableCode } from "@/lib/otp-input";
import {
  beginMfa,
  confirmMfa,
  disableMfa,
  isWellFormedCode,
  type MfaFailure,
  type MfaSetup,
} from "@/lib/api/mfa";

/**
 * Account security: turn two-step sign-in on or off for the signed-in user.
 *
 * Setup is two steps and nothing is enabled until the user proves their
 * authenticator works: the server holds the new secret as pending, and only a
 * valid code confirms it. Turning it off also needs a current code, so a
 * stolen session alone cannot remove the second factor. The secret is shown
 * once, here, for scanning or typing; it is never stored in the browser.
 */

const INPUT =
  "rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-[var(--text-sm)] text-[var(--fg)] w-full max-w-[12rem] tracking-[0.3em] font-mono";
const LABEL = "text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]";

const MESSAGES: Record<MfaFailure, string> = {
  invalid_code: "That code was not accepted. Check your authenticator and try the current code.",
  already_enabled: "Two-step sign-in is already on for this account.",
  unavailable: "Two-step sign-in is temporarily unavailable. Nothing was changed. Try again shortly.",
  unauthenticated: "Your session has ended. Sign in again.",
  not_configured:
    "Two-step sign-in is not set up on this server yet, so it cannot be turned on. Nothing was changed. Your administrator has been told what to configure.",
  rate_limited: "Too many codes were not accepted. Nothing was changed. Wait a few minutes, then try the current code.",
  error: "Something went wrong and nothing was changed.",
};

export function SecurityScreen() {
  const router = useRouter();
  const { isLoading, isAuthenticated, mfaEnabled, mfaEnrolRequired, email } = useSession();
  const [setup, setSetup] = useState<(MfaSetup & { qr: string }) | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MfaFailure | "bad_format" | null>(null);
  const [justEnabled, setJustEnabled] = useState(false);
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");

  // Same input rules as sign-in (lib/otp-input.ts): digits only, separators dropped, pasted text refused whole.
  function onCodeChange(raw: string) {
    const r = normalizeOtpInput(raw);
    if (r.ok) {
      setCode(r.value);
      if (error === "bad_format") setError(null);
    } else {
      setError("bad_format");
    }
  }

  async function copyKey(secret: string) {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied("copied");
    } catch {
      setCopied("failed"); // the key stays visible for typing
    }
  }

  if (isLoading) return <AuthorizingState />;
  if (!isAuthenticated) {
    return <ErrorState title="Sign in to manage your account security" description="Your session could not be confirmed." />;
  }

  async function start() {
    setBusy(true);
    setError(null);
    const r = await beginMfa();
    if (!r.ok) {
      setBusy(false);
      setError(r.reason);
      return;
    }
    const QRCode = (await import("qrcode")).default;
    const qr = await QRCode.toDataURL(r.value.uri);
    setSetup({ ...r.value, qr });
    setCopied("idle");
    setCode("");
    setBusy(false);
  }

  async function submit(e: React.FormEvent, action: "confirm" | "disable") {
    e.preventDefault();
    if (!isWellFormedCode(code) || !isSubmittableCode(code)) {
      setError("bad_format");
      return;
    }
    setBusy(true);
    setError(null);
    const r = action === "confirm" ? await confirmMfa(code) : await disableMfa(code);
    setBusy(false);
    if (!r.ok) {
      setError(r.reason);
      return;
    }
    if (r.reauth) {
      // The enrolment-only session has ended server-side; a normal sign-in (with the new code) follows.
      await mutate("/api/auth/me", undefined, { revalidate: false }); // drop the cached session state
      router.replace("/login?mfa=enrolled");
      return;
    }
    setSetup(null);
    setCode("");
    setJustEnabled(action === "confirm");
    await mutate("/api/auth/me");
  }

  return (
    <VStack gap="lg">
      <Section
        eyebrow="Account"
        title="Account security"
        description={email ? `Signed in as ${email}.` : undefined}
        spacing="sm"
      >
        <Card>
          <VStack gap="md">
            <div className="flex items-center gap-2">
              <h2 className="text-[var(--text-sm)] font-medium text-[var(--fg)]">Two-step sign-in</h2>
              {mfaEnabled === null ? (
                <Skeleton className="h-5 w-16" />
              ) : (
                <Badge intent={mfaEnabled ? "success" : "warning"}>{mfaEnabled ? "On" : "Off"}</Badge>
              )}
            </div>

            {mfaEnrolRequired && (
              <p role="status" className="text-[var(--text-sm)] text-[var(--fg)]">
                Your account needs two-step sign-in. Set it up now: nothing else is available until you do.
              </p>
            )}

            {error && (
              <p role="alert" className="text-[var(--text-sm)] text-[var(--danger,#d4574b)]">
                {error === "bad_format" ? "Enter the 6-digit code from your authenticator app." : MESSAGES[error]}
              </p>
            )}

            {justEnabled && (
              <p role="status" className="text-[var(--text-sm)] text-[var(--fg)]">
                Two-step sign-in is on. Sign out and sign back in to use it; some administrator actions need a session
                that was started with a code.
              </p>
            )}

            {mfaEnabled === false && !setup && (
              <>
                <p className="text-[var(--text-sm)] text-[var(--fg-muted)]">
                  Add a second step to signing in: a 6-digit code from an authenticator app on your phone.
                </p>
                <div>
                  <Button variant="primary" size="md" onClick={start} disabled={busy}>
                    {busy ? "Starting…" : "Set up two-step sign-in"}
                  </Button>
                </div>
              </>
            )}

            {mfaEnabled === false && setup && (
              <form onSubmit={(e) => submit(e, "confirm")} className="flex flex-col gap-3">
                <ol className="list-decimal pl-5 text-[var(--text-sm)] text-[var(--fg-muted)] space-y-1">
                  <li>
                    Open an authenticator app (Google Authenticator, Microsoft Authenticator or any standard TOTP app),
                    tap <strong className="text-[var(--fg)]">+</strong> and scan this code.
                  </li>
                  <li>Enter the 6-digit code it shows to confirm. Nothing changes until a code is accepted.</li>
                </ol>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={setup.qr} alt="QR code for your authenticator app" width={180} height={180} className="bg-white p-2 rounded" />
                <details>
                  <summary className="cursor-pointer text-[var(--text-xs)] text-[var(--fg-muted)]">Can't scan? Enter the key by hand</summary>
                  <code className="block mt-1 break-all text-[var(--text-sm)] text-[var(--fg)]">{setup.secret}</code>
                  <div className="mt-1 flex items-center gap-2">
                    <Button type="button" variant="ghost" size="sm" onClick={() => void copyKey(setup.secret)}>
                      Copy key
                    </Button>
                    <span aria-live="polite" className="text-[var(--text-xs)] text-[var(--fg-muted)]">
                      {copied === "copied" ? "Copied." : copied === "failed" ? "Copy is not available here; type the key instead." : ""}
                    </span>
                  </div>
                  <p className="mt-1 text-[var(--text-xs)] text-[var(--fg-muted)]">
                    In the app choose &ldquo;Enter a setup key&rdquo;, give it a name such as Tricognita, paste this key
                    and keep the type <strong className="text-[var(--fg)]">Time based</strong>.
                  </p>
                </details>
                <label className="flex flex-col gap-1">
                  <span className={LABEL}>6-digit code</span>
                  <input
                    className={INPUT}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={7}
                    value={code}
                    onChange={(e) => onCodeChange(e.target.value)}
                    aria-invalid={error === "invalid_code" || error === "bad_format"}
                  />
                </label>
                <div className="flex gap-2">
                  <Button type="submit" variant="primary" size="md" disabled={busy}>
                    {busy ? "Checking…" : "Turn on"}
                  </Button>
                  <Button type="button" variant="ghost" size="md" onClick={() => { setSetup(null); setError(null); }} disabled={busy}>
                    Cancel
                  </Button>
                </div>
              </form>
            )}

            {mfaEnabled === true && (
              <form onSubmit={(e) => submit(e, "disable")} className="flex flex-col gap-3">
                <p className="text-[var(--text-sm)] text-[var(--fg-muted)]">
                  Your account asks for a code at every sign-in. To turn it off, enter a current code.
                </p>
                <label className="flex flex-col gap-1">
                  <span className={LABEL}>Current 6-digit code</span>
                  <input
                    className={INPUT}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={7}
                    value={code}
                    onChange={(e) => onCodeChange(e.target.value)}
                    aria-invalid={error === "invalid_code" || error === "bad_format"}
                  />
                </label>
                <div>
                  <Button type="submit" variant="ghost" size="md" disabled={busy}>
                    {busy ? "Checking…" : "Turn off two-step sign-in"}
                  </Button>
                </div>
              </form>
            )}
          </VStack>
        </Card>

        {mfaEnabled === true && !mfaEnrolRequired && <RecoveryCodes />}

        <Card>
          <VStack gap="sm">
            <h2 className="text-[var(--text-sm)] font-medium text-[var(--fg)]">About this setting</h2>
            <p className="text-[var(--text-sm)] text-[var(--fg-muted)]">
              This protects <strong className="text-[var(--fg)]">your Tricognita account</strong>: the code is asked for
              when you sign in here. It is not the same as the identity controls under Controls (for example
              &ldquo;Users have multi-factor authentication&rdquo;), which check the users of a connected cloud account,
              not yours.
            </p>
            <p className="text-[var(--text-sm)] text-[var(--fg-muted)]">
              Lost your phone? An administrator of your organisation can reset your two-step sign-in from the Users
              page; you then sign in with your password and set it up again. Administrators cannot reset their own,
              so keep the &ldquo;enter the key by hand&rdquo; value somewhere safe, such as a password manager.
            </p>
          </VStack>
        </Card>
      </Section>

      {!mfaEnrolRequired && <Sessions />}
      <PasswordSection />
      <DeactivateAccountSection />
    </VStack>
  );
}

function PasswordSection() {
  const router = useRouter();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setStatus(null);
    if (next.length < 12) {
      setStatus({ ok: false, text: "New password must be at least 12 characters." });
      return;
    }
    if (next !== confirm) {
      setStatus({ ok: false, text: "The new passwords do not match." });
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/auth/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ current, next }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msgMap: Record<string, string> = {
          invalid_current_password: "Your current password was not accepted.",
          password_too_short: "New password does not meet minimum length.",
          identity_unavailable: "Identity service is unavailable. Try again shortly.",
        };
        setStatus({ ok: false, text: msgMap[body?.error] ?? body?.error ?? "Could not change password." });
        return;
      }
      setCurrent("");
      setNext("");
      setConfirm("");
      if (body?.reauth) {
        await mutate(() => true, undefined, { revalidate: false });
        router.replace("/login?changed=1");
        return;
      }
      setStatus({ ok: true, text: "Password updated." });
    } catch {
      setStatus({ ok: false, text: "Network error while changing password." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section title="Password" description="Update your account password. Changing it signs out all active sessions.">
      <Card>
        <form onSubmit={onSubmit} className="space-y-4 max-w-md">
          <div>
            <label htmlFor="current-password" className="block text-[11px] font-medium uppercase tracking-wider text-[var(--fg-muted)] mb-1">
              Current password
            </label>
            <input
              id="current-password"
              type="password"
              autoComplete="current-password"
              required
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              disabled={busy}
              className="w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[var(--text-sm)] text-[var(--fg)]"
            />
          </div>
          <div>
            <label htmlFor="new-password" className="block text-[11px] font-medium uppercase tracking-wider text-[var(--fg-muted)] mb-1">
              New password
            </label>
            <input
              id="new-password"
              type="password"
              autoComplete="new-password"
              required
              value={next}
              onChange={(e) => setNext(e.target.value)}
              disabled={busy}
              placeholder="At least 12 characters"
              className="w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[var(--text-sm)] text-[var(--fg)]"
            />
          </div>
          <div>
            <label htmlFor="confirm-password" className="block text-[11px] font-medium uppercase tracking-wider text-[var(--fg-muted)] mb-1">
              Confirm new password
            </label>
            <input
              id="confirm-password"
              type="password"
              autoComplete="new-password"
              required
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              disabled={busy}
              className="w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[var(--text-sm)] text-[var(--fg)]"
            />
          </div>
          {status && (
            <p role={status.ok ? "status" : "alert"} className={status.ok ? "text-[var(--text-xs)] text-[var(--emerald-400)]" : "text-[var(--text-xs)] text-[var(--rose-400)]"}>
              {status.text}
            </p>
          )}
          <Button type="submit" variant="secondary" loading={busy} disabled={busy || !current || !next || !confirm}>
            Change password
          </Button>
        </form>
      </Card>
    </Section>
  );
}

function DeactivateAccountSection() {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function deactivate() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/account", { method: "DELETE" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msgMap: Record<string, string> = {
          last_admin: "You are the last active administrator in this organisation. Appoint another administrator before deactivating your account.",
          identity_unavailable: "Identity service is unavailable. Try again shortly.",
        };
        setError(msgMap[body?.error] ?? body?.error ?? "Could not deactivate account.");
        setConfirming(false);
        return;
      }
      await mutate(() => true, undefined, { revalidate: false });
      router.replace("/login?deleted=1");
    } catch {
      setError("Network error while deactivating account.");
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section
      title="Deactivation & offboarding"
      description="Self-serve user deactivation and checklist before disconnecting an organisation."
    >
      <Card>
        <VStack gap="md">
          <div className="space-y-1.5 text-[var(--text-xs)] text-[var(--fg-muted)] max-w-prose leading-relaxed">
            <p className="font-medium text-[var(--fg)]">Before disconnecting cloud accounts or closing an organisation</p>
            <p>
              Export compliance reports (CSV/JSON) and evidence under Reports &rarr; Compliance Reports before disconnecting cloud accounts or removing the read-only IAM role in AWS.
            </p>
            <p>
              For full organisation offboarding or bulk workspace data export, contact{" "}
              <a href="mailto:support@tricognita.com?subject=Tricognita%20Offboarding%20Request" className="text-[var(--fg)] underline">
                support@tricognita.com
              </a>
              .
            </p>
          </div>
          <div className="border-t border-[var(--border)] pt-3 space-y-3">
            <p className="text-[var(--text-xs)] text-[var(--fg-muted)] max-w-prose">
              Deactivating your own user account immediately ends all active sessions and blocks sign-in. Audit history is preserved, and the last active administrator cannot deactivate themselves until another administrator is added.
            </p>
            {error && (
              <p role="alert" className="text-[var(--text-xs)] text-[var(--rose-400)]">
                {error}
              </p>
            )}
            <Button variant="danger" size="sm" disabled={busy} onClick={() => setConfirming(true)}>
              Deactivate my account
            </Button>
          </div>
          <ConfirmDangerous
            open={confirming}
            onClose={() => setConfirming(false)}
            title="Deactivate your user account"
            description="Your active sessions will end immediately and you will no longer be able to sign in. Organisation data and audit records remain intact."
            confirmPhrase="DEACTIVATE"
            confirmLabel="Deactivate my account"
            loading={busy}
            onConfirm={deactivate}
          />
        </VStack>
      </Card>
    </Section>
  );
}
