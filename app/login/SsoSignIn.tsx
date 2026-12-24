"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { AUTH_INPUT, AUTH_INPUT_CENTER, AUTH_SUBMIT } from "@/app/components/ui/authStyles";
import { ssoErrorMessage } from "@/lib/login-messages";
import { isSubmittableCode, normalizeOtpInput, OTP_NOT_DIGITS_HINT } from "@/lib/otp-input";

const LABEL = "block text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-2";

function Alert({ message }: { message: string | null }) {
  return (
    <div aria-live="assertive">
      {message && <p className="rounded-lg border border-red-800/60 bg-red-950/40 px-3 py-2 text-xs text-red-300">{message}</p>}
    </div>
  );
}

async function post(path: string, body: unknown): Promise<{ ok: boolean; data: { error?: string; authorize_url?: string } }> {
  try {
    const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { ok: res.ok, data: await res.json().catch(() => ({})) };
  } catch {
    return { ok: false, data: { error: "sso_unavailable" } };
  }
}

/** "Sign in with SSO": one field, then the browser goes to the identity provider. */
export function SsoSignIn() {
  const [open, setOpen] = useState(false);
  const [organisation, setOrganisation] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (organisation.includes("@")) {
      setError(ssoErrorMessage("organisation_name_only"));
      return;
    }
    setError(null);
    setBusy(true);
    const { ok, data } = await post("/api/auth/sso/start", { organisation });
    if (ok && data.authorize_url) {
      window.location.assign(data.authorize_url);
      return;
    }
    setError(ssoErrorMessage(data.error ?? "sso_unavailable"));
    setBusy(false);
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="w-full text-xs text-zinc-300 underline hover:text-zinc-100">
        Sign in with SSO
      </button>
    );
  }
  return (
    <form onSubmit={onSubmit} className="space-y-3 border-t border-zinc-800 pt-4" noValidate>
      <div>
        <label htmlFor="ssoOrganisation" className={LABEL}>Organisation</label>
        <input
          id="ssoOrganisation"
          type="text"
          autoComplete="organization"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus
          required
          maxLength={253}
          value={organisation}
          onChange={(e) => setOrganisation(e.target.value)}
          className={AUTH_INPUT}
          aria-describedby="ssoOrganisation-hint"
        />
        <p id="ssoOrganisation-hint" className="mt-2 text-xs text-zinc-500">Your administrator can tell you the name.</p>
      </div>
      <Alert message={error} />
      <button type="submit" disabled={busy || !organisation.trim()} className={AUTH_SUBMIT}>
        {busy ? "Redirecting…" : "Continue with SSO"}
      </button>
    </form>
  );
}

/** The second factor after single sign-on. One try: a refused code means starting again. */
export function SsoMfaForm() {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!isSubmittableCode(code)) {
      setError(OTP_NOT_DIGITS_HINT);
      return;
    }
    setError(null);
    setBusy(true);
    const { ok, data } = await post("/api/auth/sso/mfa", { mfaCode: code });
    if (ok) {
      router.push("/dashboard");
      router.refresh();
      return;
    }
    setError(ssoErrorMessage(data.error ?? "sso_unavailable"));
    if (data.error !== "rate_limited") setOver(true);
    setBusy(false);
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate aria-labelledby="sso-mfa-heading">
      <h2 id="sso-mfa-heading" className="text-sm font-semibold text-zinc-100">Two-step sign-in</h2>
      {!over && (
        <div>
          <label htmlFor="ssoMfaCode" className={LABEL}>Authenticator code</label>
          <input
            id="ssoMfaCode"
            name="one-time-code"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={7}
            autoFocus
            required
            value={code}
            onChange={(e) => {
              const r = normalizeOtpInput(e.target.value);
              if (r.ok) setCode(r.value);
              setError(r.ok ? null : OTP_NOT_DIGITS_HINT);
            }}
            className={AUTH_INPUT_CENTER}
            placeholder="000000"
          />
        </div>
      )}
      <Alert message={error} />
      {!over && (
        <button type="submit" disabled={busy || !isSubmittableCode(code)} className={AUTH_SUBMIT}>
          {busy ? "Verifying…" : "Verify"}
        </button>
      )}
      <button type="button" onClick={() => router.replace("/login")} className="w-full text-xs text-zinc-300 underline hover:text-zinc-100">
        {over ? "Start again" : "Back to login"}
      </button>
    </form>
  );
}
