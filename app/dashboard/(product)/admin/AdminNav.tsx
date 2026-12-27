"use client";

import { usePathname } from "next/navigation";
import { canDo, type Capability } from "@/lib/rbac";
import { useSession } from "@/lib/use-session";
import { Tabs, type TabItem } from "@/lib/ui";

const BASE = "/dashboard/admin";

const TABS: Array<TabItem & { capability: Capability }> = [
  { id: `${BASE}/users`, label: "Users", href: `${BASE}/users`, capability: "manageUsers" },
  { id: `${BASE}/access-reviews`, label: "Access reviews", href: `${BASE}/access-reviews`, capability: "manageUsers" },
  { id: `${BASE}/custom-roles`, label: "Custom roles", href: `${BASE}/custom-roles`, capability: "manageUsers" },
  { id: `${BASE}/custom-frameworks`, label: "Custom frameworks", href: `${BASE}/custom-frameworks`, capability: "viewControls" },
  { id: `${BASE}/alert-routes`, label: "Alert routes", href: `${BASE}/alert-routes`, capability: "manageAlertRoutes" },
  { id: `${BASE}/api-keys`, label: "API keys", href: `${BASE}/api-keys`, capability: "manageApiKeys" },
  { id: `${BASE}/settings`, label: "Settings", href: `${BASE}/settings`, capability: "manageSettings" },
];

export function AdminNav() {
  const pathname = usePathname() ?? `${BASE}/users`;
  const { role } = useSession();
  const visible = role ? TABS.filter((t) => canDo(role, t.capability)) : TABS;
  const active =
    visible.map((t) => t.id)
      .filter((id) => pathname === id || pathname.startsWith(`${id}/`))
      .sort((a, b) => b.length - a.length)[0] ?? visible[0]?.id ?? `${BASE}/users`;

  return <Tabs items={visible} activeId={active} ariaLabel="Administration" />;
}
