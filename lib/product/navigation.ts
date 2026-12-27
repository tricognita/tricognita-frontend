/**
 * Product navigation — the locked information architecture
 * (FRONTEND_ROUTE_MAP.md).
 *
 * One declaration drives the sidebar, the mobile drawer and breadcrumb labels.
 * Every item names the capability that gates it; the Sidebar hides what the
 * role cannot do. Hiding is presentation only — the backend authorises.
 *
 * Control domains are query filters on one Controls list, not seven routes.
 */

import type { LucideIcon } from "lucide-react";
import {
  BadgeCheck,
  Bell,
  Bot,
  Bug,
  Container,
  Boxes,
  Building2,
  ClipboardList,
  Cloud,
  Code,
  CreditCard,
  Database,
  FileText,
  Fingerprint,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  Radar,
  ScanEye,
  ScanSearch,
  ScrollText,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  Route,
  Users,
  Waypoints,
  Wrench,
} from "lucide-react";
import type { Capability } from "@/lib/rbac";
import { customRoleAllows, type HeldRole } from "@/lib/custom-roles";
import { CONTROL_DOMAINS, CONTROL_DOMAIN_LABEL } from "@/lib/domain";

export interface NavItem {
  label: string;
  href: string;
  /**
   * Rail icon. Required on top-level items: between lg and xl the sidebar is a
   * 64px rail where the icon is the only thing a reader can see, so an item
   * without one is unidentifiable. Sub-items never appear in the rail.
   */
  icon?: LucideIcon;
  capability?: Capability;
  /** What the page asks the API for first: someone whose custom role is refused that does not see the item. */
  reads?: string;
  /** Marks the item active for any URL under this prefix. */
  matchPrefix?: string;
  children?: NavItem[];
}

export interface NavSection {
  id: string;
  /** Section heading; omitted for the first, unlabelled group. */
  title?: string;
  items: NavItem[];
}

export const PRODUCT_BASE = "/dashboard";

export const PRODUCT_NAV: NavSection[] = [
  {
    id: "main",
    items: [
      { label: "Overview", reads: "/api/controls", href: `${PRODUCT_BASE}/overview`, icon: LayoutDashboard, capability: "viewControls" },
      {
        label: "Controls",
        reads: "/api/controls",
        href: `${PRODUCT_BASE}/controls`,
        icon: ListChecks,
        matchPrefix: `${PRODUCT_BASE}/controls`,
        capability: "viewControls",
        children: [
          ...CONTROL_DOMAINS.map((d) => ({
            label: CONTROL_DOMAIN_LABEL[d],
            href: `${PRODUCT_BASE}/controls?domain=${d.toLowerCase()}`,
            capability: "viewControls" as Capability,
          })),
          { label: "Custom frameworks", href: `${PRODUCT_BASE}/admin/custom-frameworks`, capability: "viewControls" as Capability },
        ],
      },
      { label: "All problems", reads: "/api/cloud/problems", href: `${PRODUCT_BASE}/problems`, icon: ShieldAlert, matchPrefix: `${PRODUCT_BASE}/problems`, capability: "viewFindings" },
      {
        label: "Findings",
        reads: "/api/findings",
        href: `${PRODUCT_BASE}/findings`,
        icon: ShieldAlert,
        matchPrefix: `${PRODUCT_BASE}/findings`,
        capability: "viewFindings",
      },
      { label: "Vulnerabilities", reads: "/api/cloud/package-vulnerabilities", href: `${PRODUCT_BASE}/vulnerabilities`, icon: Bug, capability: "viewCloudResources" },
      { label: "Containers", reads: "/api/cloud/containers", href: `${PRODUCT_BASE}/containers`, icon: Container, capability: "viewCloudResources" },
      {
        // Extended scans (engine-neutral, contract 0b). Reading is scan:read, the same roles as Findings; starting a scan is gated on
        // the page (ADMIN, SECOPS) and by the edge.
        label: "Extended scans",
        reads: "/api/scans",
        href: `${PRODUCT_BASE}/scans`,
        icon: ScanSearch,
        matchPrefix: `${PRODUCT_BASE}/scans`,
        capability: "viewFindings",
      },
      {
        label: "Code security",
        reads: "/api/code/scans",
        href: `${PRODUCT_BASE}/code-security`,
        icon: Code,
        matchPrefix: `${PRODUCT_BASE}/code-security`,
        capability: "viewFindings",
        children: [
          { label: "Software components", href: `${PRODUCT_BASE}/code-security/components`, capability: "viewFindings" },
          { label: "Licence rules", href: `${PRODUCT_BASE}/code-security/licenses`, capability: "viewFindings" },
          { label: "GitHub pull requests", href: `${PRODUCT_BASE}/code-security/github`, capability: "viewFindings" },
          { label: "Rule parity", href: `${PRODUCT_BASE}/code-security/rules`, capability: "viewFindings" },
        ],
      },
      {
        label: "Assurance",
        reads: "/api/verification-runs",
        href: `${PRODUCT_BASE}/assurance`,
        icon: BadgeCheck,
        matchPrefix: `${PRODUCT_BASE}/assurance`,
        capability: "viewControls",
        children: [
          { label: "Verification", href: `${PRODUCT_BASE}/assurance/verification`, capability: "viewControls" },
          { label: "History", href: `${PRODUCT_BASE}/assurance/history`, capability: "viewControls" },
          { label: "Drift", href: `${PRODUCT_BASE}/assurance/drift`, capability: "viewControls" },
          { label: "Exceptions", href: `${PRODUCT_BASE}/assurance/exceptions`, capability: "viewControls" },
        ],
      },
      {
        label: "Reports",
        reads: "/api/reports",
        href: `${PRODUCT_BASE}/reports`,
        icon: FileText,
        matchPrefix: `${PRODUCT_BASE}/reports`,
        capability: "exportReports",
        children: [
          { label: "Monthly assurance", href: `${PRODUCT_BASE}/reports/monthly`, capability: "exportReports" },
          { label: "Customer review", href: `${PRODUCT_BASE}/reports/customer-review`, capability: "exportReports" },
          { label: "Evidence", href: `${PRODUCT_BASE}/reports/evidence`, capability: "viewEvidence" },
        ],
      },
    ],
  },
  {
    id: "operations",
    title: "Operations",
    items: [
      { label: "Operations", reads: "/api/remediation", href: `${PRODUCT_BASE}/operations`, icon: ClipboardList, capability: "viewOperations" },
      {
        label: "Remediation",
        reads: "/api/remediation",
        href: `${PRODUCT_BASE}/remediation`,
        icon: Wrench,
        matchPrefix: `${PRODUCT_BASE}/remediation`,
        capability: "requestRemediation",
      },
      { label: "Assets", reads: "/api/cloud/resources", href: `${PRODUCT_BASE}/assets`, icon: Boxes, capability: "viewCloudResources", matchPrefix: `${PRODUCT_BASE}/assets`,
        children: [{ label: "Changes between scans", href: `${PRODUCT_BASE}/assets/changes`, capability: "viewCloudResources" }] },
      { label: "Ownership", reads: "/api/ownership-rules", href: `${PRODUCT_BASE}/ownership`, icon: UserCheck, capability: "viewCloudResources" },
      { label: "AI assets", reads: "/api/aws/ai-assets", href: `${PRODUCT_BASE}/ai-assets`, icon: Bot, capability: "viewCloudResources" },
      { label: "Identity risk", reads: "/api/cloud/ciem", href: `${PRODUCT_BASE}/identity-risk`, icon: Fingerprint, capability: "viewCloudResources" },
      { label: "Data security", reads: "/api/cloud/dspm", href: `${PRODUCT_BASE}/data-security`, icon: Database, capability: "viewFindings" },
      { label: "Kubernetes", reads: "/api/cloud/kspm", href: `${PRODUCT_BASE}/kubernetes`, icon: Container, matchPrefix: `${PRODUCT_BASE}/kubernetes`, capability: "viewFindings", children: [{ label: "Running clusters", href: `${PRODUCT_BASE}/kubernetes/clusters`, capability: "viewFindings" }, { label: "Benchmark coverage", href: `${PRODUCT_BASE}/kubernetes/coverage`, capability: "viewFindings" }] },
      { label: "Threats", reads: "/api/cloud/threats", href: `${PRODUCT_BASE}/threats`, icon: Radar, matchPrefix: `${PRODUCT_BASE}/threats`, capability: "viewFindings" },
      { label: "Coverage", reads: "/api/cloud/cnapp/summary", href: `${PRODUCT_BASE}/coverage`, icon: ScanEye, capability: "viewFindings" },
      { label: "Check coverage", reads: "/api/cloud/engine-coverage", href: `${PRODUCT_BASE}/check-coverage`, icon: ScanEye, capability: "viewFindings" },
      { label: "Attack paths", reads: "/api/aws/attack-paths", href: `${PRODUCT_BASE}/attack-paths`, icon: Route, capability: "viewCloudResources" },
      { label: "Security graph", reads: "/api/aws/security-graph", href: `${PRODUCT_BASE}/security-graph`, icon: Waypoints, capability: "viewCloudResources" },
      { label: "Cloud accounts", reads: "/api/cloud-accounts", href: `${PRODUCT_BASE}/cloud-accounts`, icon: Cloud, capability: "viewCloudResources" },
      { label: "Alert delivery", reads: "/api/alert-deliveries", href: `${PRODUCT_BASE}/alert-deliveries`, icon: Bell, capability: "viewControls" },
    ],
  },
  {
    id: "admin",
    title: "Administration",
    items: [
      { label: "Audit trail", reads: "/api/audit-trail", href: `${PRODUCT_BASE}/audit-trail`, icon: ScrollText, capability: "viewAuditTrail" },
      { label: "Users", reads: "/api/auth/users", href: `${PRODUCT_BASE}/admin/users`, icon: Users, capability: "manageUsers" },
      { label: "Alert routes", reads: "/api/alert-routes", href: `${PRODUCT_BASE}/admin/alert-routes`, icon: Bell, capability: "manageAlertRoutes" },
      { label: "API keys", reads: "/api/auth/api-keys", href: `${PRODUCT_BASE}/admin/api-keys`, icon: KeyRound, capability: "manageApiKeys" },
      { label: "Settings", reads: "/api/settings", href: `${PRODUCT_BASE}/admin/settings`, icon: Building2, capability: "manageSettings" },
    ],
  },
  {
    id: "account",
    title: "Account",
    items: [
      // No capability: every signed-in role manages its own sign-in security.
      { label: "Account security", href: `${PRODUCT_BASE}/account/security`, icon: ShieldCheck },
      { label: "Plan and usage", reads: "/api/usage", href: `${PRODUCT_BASE}/account/plan`, icon: CreditCard },
    ],
  },
];

/** The menu for someone who may hold a custom role. Presentation only, like the capabilities above. */
export function navFor(role: string | null, held: HeldRole | null): NavSection[] {
  if (!held) return PRODUCT_NAV;
  return PRODUCT_NAV.map((s) => ({ ...s, items: s.items.filter((i) => !i.reads || customRoleAllows(role ?? "", held, "GET", i.reads)) }))
    .filter((s) => s.items.length > 0);
}

/** True when `pathname` should mark `item` as the current page. */
export function isNavItemActive(item: NavItem, pathname: string): boolean {
  if (item.matchPrefix) return pathname === item.matchPrefix || pathname.startsWith(`${item.matchPrefix}/`);
  return pathname === item.href;
}
