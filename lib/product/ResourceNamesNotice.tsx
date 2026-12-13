import type { Query } from "@/lib/data";

/**
 * ResourceNamesNotice — says so when the resource names behind a screen did not load.
 *
 * Without it a failed resource list is invisible: rows fall back to opaque references, filters by name match
 * nothing, and the page reads as complete. Renders nothing unless the resource query failed.
 */
export function ResourceNamesNotice({ query }: { query: Pick<Query<unknown>, "error" | "refresh"> }) {
  if (!query.error) return null;
  return (
    <p role="status" className="text-[var(--text-xs)] text-[var(--fg-muted)]">
      Resource names could not be loaded, so resources are shown by reference and name search is incomplete.{" "}
      <button type="button" className="underline" onClick={query.refresh}>
        Try again
      </button>
    </p>
  );
}
