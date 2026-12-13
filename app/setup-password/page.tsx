import type { Metadata } from "next";
import SetupPasswordForm from "./SetupPasswordForm";

export const dynamic = "force-dynamic";

// The link carries a one-time token in the query string: keep it out of Referer headers and search indexes.
export const metadata: Metadata = {
  title: "Set your password | Tricognita",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

export default function SetupPasswordPage() {
  return (
    <div className="min-h-screen bg-zinc-950 flex flex-col items-center justify-center p-6 font-mono">
      <div className="w-full max-w-md space-y-8">
        <div className="text-center">
          <h1 className="text-2xl font-bold text-zinc-100 tracking-tight">Set your password</h1>
          <p className="mt-2 text-sm text-zinc-500">Choose a password for your Tricognita account. The link works once.</p>
        </div>
        <div className="bg-zinc-900/50 border border-zinc-800 rounded-2xl p-8 backdrop-blur-sm shadow-2xl">
          <SetupPasswordForm />
        </div>
      </div>
    </div>
  );
}
