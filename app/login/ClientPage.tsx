"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, Suspense } from "react";
import { shouldTryResume, tryRefreshOnce } from "@/lib/session-refresh";
import { AUTH_INPUT, AUTH_INPUT_CENTER, AUTH_SUBMIT } from "@/app/components/ui/authStyles";
import { loginErrorMessage, ssoErrorMessage } from "@/lib/login-messages";
import { SsoMfaForm, SsoSignIn } from "./SsoSignIn";
import { safeNext } from "@/lib/safe-next"; // same-origin post-login redirect only
import { normalizeOtpInput, isSubmittableCode, OTP_NOT_DIGITS_HINT } from "@/lib/otp-input";
import { formatRecoveryTyping, isSubmittableRecovery, normalizeRecoveryInput } from "@/lib/recovery-code";


function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get("next"));
  const expired = params.get("expired") === "1";
  const deleted = params.get("deleted") === "1";
  const changed = params.get("changed") === "1";
  // Set by Account security after an enrolment that had to end the session: sign in again with a code.
  const enrolled = params.get("mfa") === "enrolled";
  // Set after new recovery codes were made: every session was ended on purpose.
  const recoveryMade = params.get("mfa") === "recovery";
  // Set by the single sign-on callback: a fixed code, or "mfa" for the second factor step.
  const sso = params.get("sso");

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mfaCode, setMfaCode] = useState("");
  const [codeHint, setCodeHint] = useState<string | null>(null);
  const [showMfa, setShowMfa] = useState(false);
  const [useRecovery, setUseRecovery] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState("");

  function onCodeChange(raw: string) {
    const r = normalizeOtpInput(raw);
    if (r.ok) {
      setMfaCode(r.value);
      setCodeHint(null);
    } else {
      setCodeHint(OTP_NOT_DIGITS_HINT); // keep the previous value; a pasted key or text is never submitted
    }
  }
  const [error, setError] = useState<string | null>(
    expired
      ? "Your session expired. Please sign in again."
      : deleted
        ? "Your user account has been deactivated."
        : ssoErrorMessage(sso),
  );
  const [showForgotHelp, setShowForgotHelp] = useState(false);
  const [loading, setLoading] = useState(false);
  // AUD-12: middleware sends an expired session here with ?next=. The refresh cookie is scoped to /api/auth, so
  // only this page can use it: try one refresh and, if the 7-day session is still good, go straight back.
  const [resuming, setResuming] = useState(() => shouldTryResume(params));
  useEffect(() => {
    if (!resuming) return;
    let cancelled = false;
    void tryRefreshOnce().then((ok) => {
      if (cancelled) return;
      if (ok) router.replace(next);
      else setResuming(false);
    });
    return () => {
      cancelled = true;
    };
  }, [resuming, router, next]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (showMfa && useRecovery && !isSubmittableRecovery(recoveryCode)) {
      setCodeHint("A recovery code is 12 letters and numbers, for example ABCD-EFGH-JKLM.");
      return;
    }
    if (showMfa && !useRecovery && !isSubmittableCode(mfaCode)) {
      setCodeHint(OTP_NOT_DIGITS_HINT);
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          showMfa
            ? useRecovery
              ? { email, password, recoveryCode: normalizeRecoveryInput(recoveryCode) }
              : { email, password, mfaCode }
            : { email, password },
        ),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(loginErrorMessage(body?.error, res.headers.get("Retry-After")));
        if (showMfa) { setMfaCode(""); setRecoveryCode(""); } // a refused code is spent or wrong either way; ask for the current one
        setLoading(false);
        return;
      }
      if (body.mfa_required) {
        // The server decides: only it knows the account has two-step sign-in. No session exists yet.
        setShowMfa(true);
        setMfaCode("");
        setError(null);
        setLoading(false);
        return;
      }
      // After a recovery code the phone is probably gone: go straight to making a fresh set instead of the dashboard.
      router.push(useRecovery ? "/dashboard/account/security?recovery=used" : next);
      router.refresh();
    } catch {
      setError("Network error. Please try again.");
      setLoading(false);
    }
  }

  if (sso === "mfa") return <SsoMfaForm />;

  if (showMfa) {
    return (
      <form onSubmit={onSubmit} className="space-y-4" noValidate aria-labelledby="mfa-heading">
        <div>
          <h2 id="mfa-heading" className="text-sm font-semibold text-zinc-100">Two-step sign-in</h2>
          <p className="mt-1 text-xs text-zinc-400">
            Open your authenticator app (for example Google Authenticator) and enter the 6-digit code shown for
            Tricognita.
          </p>
        </div>
        {useRecovery ? (
          <div>
            <label htmlFor="recoveryCode" className="block text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-2">
              Recovery code
            </label>
            <input
              id="recoveryCode"
              name="recovery-code"
              type="text"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={14}
              required
              autoFocus
              value={recoveryCode}
              onChange={(e) => { setRecoveryCode(formatRecoveryTyping(e.target.value)); setCodeHint(null); }}
              aria-describedby={codeHint ? "mfaCode-hint" : undefined}
              aria-invalid={codeHint ? true : undefined}
              className={AUTH_INPUT_CENTER}
              placeholder="ABCD-EFGH-JKLM"
            />
            {codeHint && <p id="mfaCode-hint" className="mt-2 text-xs text-amber-300">{codeHint}</p>}
          </div>
        ) : (
        <div>
          <label htmlFor="mfaCode" className="block text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-2">
            Authenticator code
          </label>
          <input
            id="mfaCode"
            name="one-time-code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="[0-9]{6}"
            maxLength={7 /* allows "123 456" to be pasted; normalised to 6 digits */}
            required
            autoFocus
            value={mfaCode}
            onChange={(e) => onCodeChange(e.target.value)}
            aria-describedby={codeHint ? "mfaCode-hint" : undefined}
            aria-invalid={codeHint ? true : undefined}
            className={AUTH_INPUT_CENTER}
            placeholder="000000"
          />
          {codeHint && (
            <p id="mfaCode-hint" className="mt-2 text-xs text-amber-300">{codeHint}</p>
          )}
        </div>
        )}
        {error && (
          <div role="alert" className="rounded-lg border border-red-800/60 bg-red-950/40 px-3 py-2 text-xs text-red-300">
            {error}
          </div>
        )}
        <button
          type="submit"
          disabled={loading || (useRecovery ? !isSubmittableRecovery(recoveryCode) : !isSubmittableCode(mfaCode))}
          className={AUTH_SUBMIT}
        >
          {loading ? "Verifying…" : "Verify"}
        </button>
        <button
          type="button"
          onClick={() => { setUseRecovery((v) => !v); setMfaCode(""); setRecoveryCode(""); setCodeHint(null); setError(null); }}
          className="w-full text-xs text-zinc-300 underline hover:text-zinc-100"
        >
          {useRecovery ? "Use my authenticator app instead" : "Lost your phone? Use a recovery code"}
        </button>
        <p className="text-[11px] text-zinc-500">
          No recovery codes either? Ask an administrator of your organisation to reset your two-step sign-in.
        </p>
        <button
          type="button"
          onClick={() => { setShowMfa(false); setUseRecovery(false); setMfaCode(""); setRecoveryCode(""); setCodeHint(null); setError(null); }}
          className="w-full text-xs text-zinc-500 hover:text-zinc-400 mt-2"
        >
          Back to login
        </button>
      </form>
    );
  }

  if (resuming) {
    return (
      <p role="status" className="text-sm text-zinc-400">
        Resuming your session…
      </p>
    );
  }

  return (
    <div className="space-y-4">
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      {changed && !error && (
        <div role="status" className="rounded-lg border border-emerald-800/60 bg-emerald-950/40 px-3 py-2 text-xs text-emerald-300">
          Your password has been updated. Sign in with your new password.
        </div>
      )}
      {enrolled && !error && (
        <div role="status" className="rounded-lg border border-emerald-800/60 bg-emerald-950/40 px-3 py-2 text-xs text-emerald-300">
          Two-step sign-in is on. Sign in again: you will be asked for a code from your authenticator app.
        </div>
      )}
      {recoveryMade && !error && (
        <div role="status" className="rounded-lg border border-emerald-800/60 bg-emerald-950/40 px-3 py-2 text-xs text-emerald-300">
          New recovery codes are ready and you were signed out everywhere. Sign in again with your password and a code.
        </div>
      )}
      <div>
        <label htmlFor="email" className="block text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-2">
          Work Email
        </label>
        <input
          id="email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          className={AUTH_INPUT}
          placeholder="you@company.com"
        />
      </div>
      <div>
        <div className="flex items-center justify-between mb-2">
          <label htmlFor="password" className="block text-xs font-semibold text-zinc-400 uppercase tracking-wider">
            Password
          </label>
          <button
            type="button"
            onClick={() => setShowForgotHelp((v) => !v)}
            className="text-xs text-violet-400 hover:text-violet-300"
          >
            Forgot?
          </button>
        </div>
        <input
          id="password"
          type="password"
          autoComplete="current-password"
          required
          minLength={8}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className={AUTH_INPUT}
          placeholder="••••••••"
        />
        {showForgotHelp && (
          <div role="region" aria-label="Password reset guidance" className="mt-2 rounded-lg border border-zinc-800 bg-zinc-900/70 p-3 text-xs text-zinc-300 space-y-1.5">
            <p className="font-medium text-zinc-100">Resetting access</p>
            <p className="text-zinc-400">
              Ask an administrator in your organisation to set a temporary password under Admin &rarr; Users, or ask Tricognita support for a one-time setup link.
            </p>
            <p className="flex flex-wrap gap-3 pt-1">
              <a href="mailto:support@tricognita.com?subject=Tricognita%20Password%20Reset" className="text-violet-400 hover:underline">
                support@tricognita.com
              </a>
              <Link href="/contact" className="text-zinc-300 hover:text-white underline">
                Open support form
              </Link>
            </p>
          </div>
        )}
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-red-800/60 bg-red-950/40 px-3 py-2 text-xs text-red-300">
          {error}
        </div>
      )}

      <button
        type="submit"
        disabled={loading}
        className={AUTH_SUBMIT}
      >
        {loading ? "Authenticating…" : "Sign in to Tricognita"}
      </button>

      <p className="text-xs text-zinc-500 text-center pt-2">
        New to Tricognita?{" "}
        <Link href="/register" className="text-violet-400 hover:text-violet-300 font-semibold">
          Request an account
        </Link>
      </p>
    </form>
    <SsoSignIn />
    </div>
  );
}

export default function LoginPage() {
  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100 flex flex-col">
      <header className="border-b border-zinc-800/60">
        <div className="max-w-7xl mx-auto px-6 py-4">
          <Link href="/" className="inline-flex items-center gap-2 focus:outline-none focus:ring-2 focus:ring-violet-500 rounded">
            {/* eslint-disable-next-line @next/next/no-img-element -- static brand mark */}
            <img src="/brand/tricognita-mark.png" alt="Tricognita" width={24} height={24} style={{ width: 24, height: 24 }} />
            <span className="text-sm font-semibold tracking-tight">TRICOGNITA</span>
          </Link>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-6 py-16">
        <div className="w-full max-w-md">
          <div className="text-center mb-8">
            {/* eslint-disable-next-line @next/next/no-img-element -- static brand mark */}
            <img
              src="/brand/tricognita-mark.png"
              alt="Tricognita"
              width={64}
              height={64}
              className="mx-auto mb-5"
              style={{ width: 64, height: 64 }}
            />
            <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-xs font-semibold bg-violet-950/40 text-violet-300 ring-1 ring-violet-800/60 mb-4">
              <span className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-pulse" />
              Secure Customer Portal
            </span>
            <h1 className="text-2xl font-bold text-zinc-50">Welcome back</h1>
            <p className="mt-2 text-sm text-zinc-400">
              Sign in to access the Tricognita control plane.
            </p>
          </div>

          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/40 p-6 backdrop-blur">
            <Suspense fallback={<div className="text-sm text-zinc-500">Loading…</div>}>
              <LoginForm />
            </Suspense>
          </div>

          <p className="mt-6 text-center text-[11px] text-zinc-600">
            Protected by signed sessions · Multi-factor authentication supported
          </p>
        </div>
      </main>
    </div>
  );
}
