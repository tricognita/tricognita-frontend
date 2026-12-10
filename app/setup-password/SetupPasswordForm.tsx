"use client";

import { useEffect, useState } from "react";

export default function SetupPasswordForm() {
  const [token, setToken] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    // Read the token once, then remove it from the address bar and history.
    const t = new URLSearchParams(window.location.search).get("token") ?? "";
    setToken(t);
    if (t) window.history.replaceState(null, "", window.location.pathname);
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < 12) return setError("Password must be at least 12 characters.");
    if (password !== confirm) return setError("Passwords do not match.");
    setLoading(true);
    try {
      const res = await fetch("/api/auth/setup-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || "Could not set the password.");
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "An unexpected error occurred.");
    } finally {
      setLoading(false);
    }
  }

  if (token === null) return null;
  if (done) {
    return (
      <div className="space-y-4 text-sm text-zinc-300">
        <p>Your password is set.</p>
        <a href="/login" className="block w-full text-center bg-violet-600 hover:bg-violet-500 text-white font-bold py-3 px-6 rounded-lg">Continue to sign in</a>
      </div>
    );
  }
  if (!token && !error) {
    return <p className="text-sm text-rose-400">This link is incomplete. Ask your administrator to send a new one.</p>;
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <div className="space-y-4">
        <label className="block text-[10px] uppercase tracking-widest text-zinc-500 font-bold">
          New password
          <input type="password" required autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)}
            className="mt-2 w-full bg-zinc-950 border border-zinc-800 rounded-lg px-4 py-3 text-zinc-100 text-sm focus:outline-none focus:border-violet-500" placeholder="min. 12 characters" />
        </label>
        <label className="block text-[10px] uppercase tracking-widest text-zinc-500 font-bold">
          Confirm password
          <input type="password" required autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)}
            className="mt-2 w-full bg-zinc-950 border border-zinc-800 rounded-lg px-4 py-3 text-zinc-100 text-sm focus:outline-none focus:border-violet-500" placeholder="repeat new password" />
        </label>
      </div>
      {error && <div className="p-3 bg-rose-500/10 border border-rose-500/20 rounded-lg text-xs text-rose-400">{error}</div>}
      <button type="submit" disabled={loading}
        className="w-full bg-violet-600 hover:bg-violet-500 text-white font-bold py-3 px-6 rounded-lg disabled:opacity-50 disabled:cursor-not-allowed">
        {loading ? "Saving..." : "Set password"}
      </button>
    </form>
  );
}
