export function DemoBanner({ mode }: { mode?: string }) {
  if (mode !== "1") return null;
  return (
    <aside aria-label="Demo environment" className="relative z-50 shrink-0 bg-amber-100 px-4 py-2 text-center text-sm text-slate-950">
      <strong>Demo environment.</strong> All data is synthetic. Explore the sample results without entering credentials or connecting a real account.
    </aside>
  );
}
