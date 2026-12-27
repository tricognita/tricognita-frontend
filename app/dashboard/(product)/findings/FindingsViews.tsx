"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { VStack } from "@/lib/ui";
import { CurrentFindingsScreen } from "./CurrentFindingsScreen";
import { FindingsScreen } from "./FindingsScreen";

const VIEWS = [
  { id: "controls", label: "By control", href: "/dashboard/findings" },
  { id: "checks", label: "Scan checks", href: "/dashboard/findings?view=checks" },
] as const;

/**
 * Two lists, never mixed: "By control" is every resource failing a control, on every provider and from every kind of
 * assessment; "Scan checks" is each check a scan recorded, with fixed, not-assessed and excepted ones.
 */
export function FindingsViews() {
  const view = useSearchParams().get("view") === "checks" ? "checks" : "controls";
  return (
    <VStack gap="lg">
      <nav aria-label="Findings views" className="flex gap-4 border-b border-[var(--border)]">
        {VIEWS.map((v) => (
          <Link
            key={v.id}
            href={v.href}
            aria-current={v.id === view ? "page" : undefined}
            className={`pb-2 text-[var(--text-sm)] rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)] ${
              v.id === view ? "border-b-2 border-[var(--fg)] text-[var(--fg)]" : "text-[var(--fg-muted)] hover:text-[var(--fg)]"
            }`}
          >
            {v.label}
          </Link>
        ))}
      </nav>
      {view === "checks" ? <CurrentFindingsScreen /> : <FindingsScreen />}
    </VStack>
  );
}
