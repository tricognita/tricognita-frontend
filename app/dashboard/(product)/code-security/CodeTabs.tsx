import { Tabs } from "@/lib/ui";

const BASE = "/dashboard/code-security";

/** The pages of code security. */
export function CodeTabs({ active }: { active: "scans" | "components" | "licenses" | "github" | "rules" }) {
  return (
    <Tabs
      ariaLabel="Code security"
      activeId={active}
      items={[
        { id: "scans", label: "Scans", href: BASE },
        { id: "components", label: "Software components", href: `${BASE}/components` },
        { id: "licenses", label: "Licence rules", href: `${BASE}/licenses` },
        { id: "github", label: "GitHub", href: `${BASE}/github` },
        { id: "rules", label: "Rule parity", href: `${BASE}/rules` },
      ]}
    />
  );
}
