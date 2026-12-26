import { Tabs } from "@/lib/ui";

const BASE = "/dashboard/code-security";

/** The pages of code security. */
export function CodeTabs({ active }: { active: "scans" | "components" | "github" }) {
  return (
    <Tabs
      ariaLabel="Code security"
      activeId={active}
      items={[
        { id: "scans", label: "Scans", href: BASE },
        { id: "components", label: "Software components", href: `${BASE}/components` },
        { id: "github", label: "GitHub", href: `${BASE}/github` },
      ]}
    />
  );
}
