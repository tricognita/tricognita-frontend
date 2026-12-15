import Link from "next/link";

// Keep credentials, validation and role checks in the product connection flow.
export default function OnboardingPage() {
  return (
    <main className="min-h-screen bg-zinc-950 px-6 py-20 text-zinc-100">
      <section className="mx-auto max-w-xl space-y-6 rounded-2xl border border-zinc-800 bg-zinc-900 p-8">
        <h1 className="text-2xl font-semibold">Welcome to Tricognita</h1>
        <p>Start with a read-only AWS account connection in this pre-release beta. Hosted Azure validation is currently paused.</p>
        <ol className="list-decimal space-y-3 pl-5 text-zinc-300">
          <li>Ask your administrator to configure a read-only IAM role scoped to the AWS account you want to evaluate.</li>
          <li>Open Cloud accounts to add the connection. Enter credentials only in the connection form. If you lack access, ask your organisation administrator.</li>
          <li>When scans are enabled, start an assessment from Extended scans and check its status. Simulated results cannot establish your security posture.</li>
        </ol>
        <Link href="/dashboard/cloud-accounts" className="inline-block rounded-lg bg-violet-700 px-4 py-3 font-semibold">Open Cloud accounts</Link>
        <Link href="/dashboard/overview" className="block underline">Continue without connecting</Link>
      </section>
    </main>
  );
}
