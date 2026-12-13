import type { Control, Finding } from "@/lib/domain";

/**
 * What the finding page shows in "The control this belongs to" (D-2).
 *
 * The control catalogue is a separate request (/api/controls, module "Compliance") from the finding itself
 * (/api/findings/controls, module "Findings"). When the catalogue read fails or is refused, the panel used to
 * say "Control not available" even though the finding already carries its control's id, name and expected state.
 * Now the panel says what the finding knows, and says plainly when the full control could not be loaded.
 */
export type ControlPanel =
  | { kind: "loading" }
  | { kind: "catalogue"; control: Control }
  | { kind: "summary"; id: string; name: string; expected?: string; catalogue: "failed" | "missing" }
  | { kind: "none" };

export function controlPanel(
  finding: Pick<Finding, "controlId" | "controlName" | "expected">,
  q: { data: Control | null | undefined; isLoading: boolean; error?: Error; unavailable?: boolean },
): ControlPanel {
  if (q.data) return { kind: "catalogue", control: q.data };
  if (q.isLoading) return { kind: "loading" };
  if (!finding.controlId) return { kind: "none" };
  return {
    kind: "summary",
    id: finding.controlId,
    name: finding.controlName || finding.controlId,
    expected: finding.expected,
    catalogue: q.error || q.unavailable ? "failed" : "missing",
  };
}
