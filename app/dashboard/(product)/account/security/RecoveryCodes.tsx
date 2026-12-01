"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { mutate } from "swr";
import { Badge, Button, Card, VStack } from "@/lib/ui";
import { normalizeOtpInput, isSubmittableCode } from "@/lib/otp-input";
import { generateRecoveryCodes, recoveryStatus, type MfaFailure } from "@/lib/api/mfa";
import { LOW_CODES, recoveryCodesDocument } from "@/lib/recovery-code";

/**
 * Recovery codes: a one-time list that lets the user back in when the phone is lost.
 *
 * The codes are held in component state only (never localStorage, sessionStorage, cookies or the URL) and disappear when
 * the user leaves. Generating a set needs a current authenticator code, replaces every earlier code, and ends this
 * session on the server, so after the list is acknowledged the user signs in again.
 */

const INPUT =
  "rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5 text-[var(--text-sm)] text-[var(--fg)] w-full max-w-[12rem] tracking-[0.3em] font-mono";
const LABEL = "text-[10px] uppercase tracking-wide text-[var(--fg-subtle)]";

const MESSAGES: Record<MfaFailure, string> = {
  invalid_code: "That code was not accepted. Enter the current code from your authenticator app. A code can be used only once, so wait for the next one if you just used it.",
  already_enabled: "Two-step sign-in is already on.",
  unavailable: "Recovery codes are temporarily unavailable. Nothing was changed. Try again shortly.",
  unauthenticated: "Your session has ended. Sign in again.",
  not_configured: "Two-step sign-in is not set up on this server, so recovery codes cannot be made. Nothing was changed.",
  rate_limited: "Too many codes were not accepted. Nothing was changed. Wait a few minutes, then try the current code.",
  error: "Something went wrong and nothing was changed.",
};

export function RecoveryCodes() {
  const router = useRouter();
  const [remaining, setRemaining] = useState<number | null>(null);
  const [statusError, setStatusError] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MfaFailure | "bad_format" | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [note, setNote] = useState("");
  const ackRef = useRef<HTMLInputElement>(null);

  const [statusTry, setStatusTry] = useState(0);
  useEffect(() => {
    let live = true;
    void recoveryStatus().then((r) => {
      if (!live) return;
      if (r.ok) { setRemaining(r.value); setStatusError(false); } else setStatusError(true);
    });
    return () => { live = false; };
  }, [statusTry]);
  useEffect(() => { if (codes) ackRef.current?.focus(); }, [codes]);

  async function generate(e: React.FormEvent) {
    e.preventDefault();
    const n = normalizeOtpInput(code);
    if (!n.ok || !isSubmittableCode(n.value)) { setError("bad_format"); return; }
    setBusy(true);
    setError(null);
    const r = await generateRecoveryCodes(n.value);
    setBusy(false);
    if (!r.ok) { setError(r.reason); return; }
    setCode("");
    setCodes(r.value);
    setAcknowledged(false);
  }

  function download() {
    if (!codes) return;
    const url = URL.createObjectURL(new Blob([recoveryCodesDocument(codes, new Date())], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "tricognita-recovery-codes.txt";
    a.click();
    URL.revokeObjectURL(url);
    setNote("Downloaded. Keep the file private and delete it from Downloads once it is stored safely.");
  }
  async function copy() {
    if (!codes) return;
    try {
      await navigator.clipboard.writeText(recoveryCodesDocument(codes, new Date()));
      setNote("Copied to the clipboard. Paste it into a password manager, then clear the clipboard.");
    } catch {
      setNote("Copy is not available here. Use Print or Download instead.");
    }
  }

  async function finish() {
    // The server has already ended this session; drop the cached session and ask for a normal sign-in.
    setCodes(null);
    await mutate("/api/auth/me", undefined, { revalidate: false });
    router.replace("/login?mfa=recovery");
  }

  if (codes) {
    return (
      <Card>
        <VStack gap="md">
          <h2 className="text-[var(--text-sm)] font-medium text-[var(--fg)]">Your recovery codes</h2>
          <p role="alert" className="text-[var(--text-sm)] text-[var(--fg)]">
            This is the only time these codes are shown. Each works once. Any earlier codes no longer work, and you have been
            signed out everywhere: you will sign in again after saving these.
          </p>
          <ol aria-label="Recovery codes" className="grid grid-cols-2 gap-x-6 gap-y-1 font-mono text-[var(--text-sm)] text-[var(--fg)] print:text-black">
            {codes.map((c) => (<li key={c}>{c}</li>))}
          </ol>
          <div className="flex flex-wrap gap-2 print:hidden">
            <Button type="button" variant="ghost" size="sm" onClick={() => void copy()}>Copy</Button>
            <Button type="button" variant="ghost" size="sm" onClick={download}>Download</Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => window.print()}>Print</Button>
          </div>
          <span aria-live="polite" className="text-[var(--text-xs)] text-[var(--fg-muted)] print:hidden">{note}</span>
          <label className="flex items-start gap-2 text-[var(--text-sm)] text-[var(--fg)] print:hidden">
            <input ref={ackRef} type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} className="mt-1" />
            <span>I have saved these codes somewhere safe. I understand they cannot be shown again.</span>
          </label>
          <div className="print:hidden">
            <Button type="button" variant="primary" size="md" disabled={!acknowledged} onClick={() => void finish()}>
              Continue to sign in
            </Button>
          </div>
        </VStack>
      </Card>
    );
  }

  return (
    <Card>
      <VStack gap="md">
        <div className="flex items-center gap-2">
          <h2 className="text-[var(--text-sm)] font-medium text-[var(--fg)]">Recovery codes</h2>
          {remaining === null ? null : (
            <Badge intent={remaining === 0 ? "warning" : remaining <= LOW_CODES ? "warning" : "success"}>
              {remaining} unused
            </Badge>
          )}
        </div>
        <p role="status" className="text-[var(--text-sm)] text-[var(--fg-muted)]">
          {statusError
            ? "Could not check how many recovery codes are left."
            : remaining === 0
              ? "You have no recovery codes. Make a set now so a lost phone does not lock you out."
              : remaining !== null && remaining <= LOW_CODES
                ? `Only ${remaining} recovery code${remaining === 1 ? "" : "s"} left. Make a new set soon.`
                : "Ten single-use codes let you sign in if you lose your phone. Making a new set replaces the old one."}
        </p>
        {statusError && (
          <div>
            <Button type="button" variant="ghost" size="sm" onClick={() => { setStatusError(false); setStatusTry((n) => n + 1); }}>Check again</Button>
          </div>
        )}
        {error && (
          <p role="alert" className="text-[var(--text-sm)] text-[var(--danger,#d4574b)]">
            {error === "bad_format" ? "Enter the 6-digit code from your authenticator app." : MESSAGES[error]}
          </p>
        )}
        <form onSubmit={generate} className="flex flex-col gap-3">
          <label className="flex flex-col gap-1">
            <span className={LABEL}>Code from your authenticator, to make recovery codes</span>
            <input
              className={INPUT}
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={7}
              value={code}
              onChange={(e) => { setCode(e.target.value); if (error === "bad_format") setError(null); }}
              aria-invalid={error === "invalid_code" || error === "bad_format"}
            />
          </label>
          <div>
            <Button type="submit" variant="primary" size="md" disabled={busy}>
              {busy ? "Making codes…" : remaining === 0 ? "Make recovery codes" : "Make a new set"}
            </Button>
          </div>
          <p className="text-[var(--text-xs)] text-[var(--fg-muted)]">
            For your protection this signs you out of every device. The codes are shown once and are not stored in your browser.
          </p>
        </form>
      </VStack>
    </Card>
  );
}
