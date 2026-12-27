import { apiGet } from "./client";
import { reasonText as commonReason } from "./ai-assets";

/**
 * The security graph (GET /api/aws/security-graph), the attack paths over it (/api/aws/attack-paths) and the identities ranked
 * by risk (/api/aws/identities). The server works everything out by fixed rules; this only reads and words it. Ids are hashes and
 * account ids arrive masked. What was not read arrives as a gap and is always shown, so an empty list is never an all-clear.
 */

export type StepState = "confirmed" | "unknown";

export interface GraphGap { area: string; region: string; reason: string }

export interface GraphAccount {
  id: string;
  ref: string;
  notAssessed: string | null;
  observedAt: string | null;
  simulated: boolean;
  organizationPolicies: string;
  gaps: GraphGap[];
}

export interface GraphNode {
  id: string;
  kind: string;
  name: string;
  region: string;
  attrs: Record<string, string>;
  sensitivity: string | null;
  classification: string | null;
}

export interface GraphEdge {
  from: string;
  to: string;
  kind: string;
  state: StepState;
  source: string;
  evidence: string[];
}

export interface ScoreReason { code: string; text: string; points: number }

export interface SecurityGraph { accounts: GraphAccount[]; counts: Record<string, number>; nodes: GraphNode[]; truncated: boolean }
export interface GraphNeighbourhood { accounts: GraphAccount[]; node: GraphNode; nodes: GraphNode[]; edges: GraphEdge[]; truncated: boolean }

export interface AttackPath {
  id: string;
  score: number;
  state: "confirmed" | "possible";
  reasons: ScoreReason[];
  entry: string;
  target: string;
  steps: GraphEdge[];
}
export interface AttackPaths {
  accounts: GraphAccount[];
  nodes: Map<string, GraphNode>;
  paths: AttackPath[];
  total: number;
  maxSteps: number;
  chokePoints: Array<{ edge: GraphEdge; closes: number }>;
  truncated: boolean;
}

export interface Identity {
  id: string;
  name: string;
  kind: string;
  connectionId: string;
  admin: "yes" | "no" | "unknown";
  score: number;
  reasons: ScoreReason[];
  complete: boolean;
  unread: string[];
}
export interface Identities { accounts: GraphAccount[]; identities: Identity[]; total: number; incomplete: number; truncated: boolean }

export interface ServiceAccess {
  service: string;
  allowed: number;
  unknown: number;
  total: number;
  allResources: boolean;
  policies: string[];
  /** false when AWS reported nothing about the service's use: that is not "unused". */
  tracked: boolean;
  lastUsed: string;
}
export interface Suggestion { kind: string; services: string[]; policy: Record<string, unknown> | null }
export interface IdentityDetail {
  account: GraphAccount;
  identity: Identity;
  services: ServiceAccess[];
  suggestions: Suggestion[];
  lastUsedKnown: boolean;
  serviceLinked: boolean;
}

type Wire = Record<string, unknown>;

const bad = (key: string) => new Error(`The answer has no readable ${key}.`);
const obj = (v: unknown, key: string): Wire => {
  if (v === null || typeof v !== "object" || Array.isArray(v)) throw bad(key);
  return v as Wire;
};
const text = (o: Wire, key: string): string => {
  if (typeof o[key] !== "string") throw bad(key);
  return o[key];
};
const maybeText = (o: Wire, key: string): string => (o[key] === undefined || o[key] === null ? "" : text(o, key));
const num = (o: Wire, key: string): number => {
  const v = o[key];
  if (typeof v !== "number" || !Number.isInteger(v)) throw bad(key);
  return v;
};
const flag = (o: Wire, key: string): boolean => {
  if (typeof o[key] !== "boolean") throw bad(key);
  return o[key];
};
const list = (o: Wire, key: string): Wire[] => {
  if (!Array.isArray(o[key])) throw bad(key);
  return (o[key] as unknown[]).map((x) => obj(x, key));
};
const texts = (o: Wire, key: string): string[] => {
  const v = o[key];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw bad(key);
  return v as string[];
};
const oneOf = <T extends string>(o: Wire, key: string, allowed: readonly T[]): T => {
  const v = text(o, key) as T;
  if (!allowed.includes(v)) throw bad(key);
  return v;
};

const account = (a: Wire): GraphAccount => ({
  id: text(a, "connection_id"),
  ref: text(a, "ref"),
  notAssessed: a.not_assessed_reason === null ? null : text(a, "not_assessed_reason"),
  observedAt: maybeText(a, "observed_at") || null,
  simulated: flag(a, "simulated"),
  organizationPolicies: maybeText(a, "organization_policies"),
  gaps: list(a, "gaps").map((g) => ({ area: text(g, "area"), region: maybeText(g, "region"), reason: text(g, "reason") })),
});

const node = (n: Wire): GraphNode => ({
  id: text(n, "id"),
  kind: text(n, "kind"),
  name: text(n, "name"),
  region: maybeText(n, "region"),
  attrs: Object.fromEntries(Object.entries(obj(n.attrs, "attrs")).map(([k, v]) => [k, String(v)])),
  sensitivity: maybeText(n, "sensitivity") || null,
  classification: maybeText(n, "classification") || null,
});

const edge = (e: Wire): GraphEdge => ({
  from: text(e, "from"),
  to: text(e, "to"),
  kind: text(e, "kind"),
  state: oneOf(e, "state", ["confirmed", "unknown"] as const),
  source: text(e, "source"),
  evidence: texts(e, "evidence"),
});

const reasons = (o: Wire): ScoreReason[] => list(o, "reasons").map((r) => ({ code: text(r, "code"), text: text(r, "text"), points: num(r, "points") }));

const identity = (i: Wire): Identity => ({
  id: text(i, "id"),
  name: text(i, "name"),
  kind: text(i, "kind"),
  connectionId: text(i, "connection_id"),
  admin: oneOf(i, "admin", ["yes", "no", "unknown"] as const),
  score: num(i, "score"),
  reasons: reasons(i),
  complete: flag(i, "complete"),
  unread: texts(i, "unread"),
});

export function parseSecurityGraph(body: unknown): SecurityGraph {
  const b = obj(body, "graph");
  const counts = obj(b.counts, "counts");
  return {
    accounts: list(b, "accounts").map(account),
    counts: Object.fromEntries(Object.keys(counts).map((k) => [k, num(counts, k)])),
    nodes: list(b, "nodes").map(node),
    truncated: flag(b, "truncated"),
  };
}

/** Every edge must have both its ends: a line to nowhere would hide something. */
function checkEnds(edges: GraphEdge[], ids: { has(id: string): boolean }) {
  if (edges.some((e) => !ids.has(e.from) || !ids.has(e.to))) throw bad("nodes");
}

export function parseNeighbourhood(body: unknown): GraphNeighbourhood {
  const b = obj(body, "graph");
  const nodes = list(b, "nodes").map(node);
  const edges = list(b, "edges").map(edge);
  checkEnds(edges, new Set(nodes.map((n) => n.id)));
  return { accounts: list(b, "accounts").map(account), node: node(obj(b.node, "node")), nodes, edges, truncated: flag(b, "truncated") };
}

export function parseAttackPaths(body: unknown): AttackPaths {
  const b = obj(body, "attack paths");
  const nodes = new Map(list(b, "nodes").map(node).map((n) => [n.id, n]));
  const paths = list(b, "paths").map((p) => ({
    id: text(p, "id"),
    score: num(p, "score"),
    state: oneOf(p, "state", ["confirmed", "possible"] as const),
    reasons: reasons(p),
    entry: text(p, "entry"),
    target: text(p, "target"),
    steps: list(p, "steps").map(edge),
  }));
  const chokePoints = list(b, "choke_points").map((c) => ({ edge: edge(obj(c.edge, "edge")), closes: num(c, "closes_paths") }));
  for (const p of paths) if (p.steps.length === 0) throw bad("steps");
  checkEnds([...paths.flatMap((p) => p.steps), ...chokePoints.map((c) => c.edge)], nodes);
  return { accounts: list(b, "accounts").map(account), nodes, paths, chokePoints, total: num(b, "total"), maxSteps: num(b, "max_steps"), truncated: flag(b, "truncated") };
}

export function parseIdentities(body: unknown): Identities {
  const b = obj(body, "identities");
  return {
    accounts: list(b, "accounts").map(account),
    identities: list(b, "identities").map(identity),
    total: num(b, "total"),
    incomplete: num(b, "incomplete"),
    truncated: flag(b, "truncated"),
  };
}

export function parseIdentityDetail(body: unknown): IdentityDetail {
  const b = obj(body, "identity");
  return {
    account: account(obj(b.account, "account")),
    identity: identity(obj(b.identity, "identity")),
    services: list(b, "services").map((s) => ({
      service: text(s, "service"),
      allowed: num(s, "allowed"),
      unknown: num(s, "unknown"),
      total: num(s, "total"),
      allResources: flag(s, "all_resources"),
      policies: texts(s, "policies"),
      tracked: flag(s, "tracked"),
      lastUsed: text(s, "last_used"),
    })),
    suggestions: list(b, "suggestions").map((s) => ({ kind: text(s, "kind"), services: texts(s, "services"), policy: s.policy ? obj(s.policy, "policy") : null })),
    lastUsedKnown: flag(b, "last_used_known"),
    serviceLinked: flag(b, "service_linked"),
  };
}

export const ATTACK_PATHS_PATH = "/api/aws/attack-paths";
export const IDENTITIES_PATH = "/api/aws/identities";
export const identityPath = (id: string) => `${IDENTITIES_PATH}?${new URLSearchParams({ id })}`;
export const graphPath = (q: string, kind: string) => {
  const p = new URLSearchParams();
  if (q) p.set("q", q);
  if (kind) p.set("kind", kind);
  return `/api/aws/security-graph${p.size ? `?${p}` : ""}`;
};
export const nodePath = (node: string, depth: number) => `/api/aws/security-graph?${new URLSearchParams({ node, depth: String(depth) })}`;

export const fetchSecurityGraph = async (path: string) => parseSecurityGraph(await apiGet<unknown>(path, "The security graph"));
export const fetchNeighbourhood = async (path: string) => parseNeighbourhood(await apiGet<unknown>(path, "This part of the security graph"));
export const fetchAttackPaths = async (path: string) => parseAttackPaths(await apiGet<unknown>(path, "The attack paths"));
export const fetchIdentities = async (path: string) => parseIdentities(await apiGet<unknown>(path, "The identities"));
export const fetchIdentityDetail = async (path: string) => parseIdentityDetail(await apiGet<unknown>(path, "This identity"));

/** In the order the filter shows them. */
export const NODE_KIND_LABEL: Record<string, string> = {
  internet: "Internet",
  anyone: "Anyone with an AWS account",
  external_account: "Other AWS account",
  identity_provider: "Identity provider",
  root_user: "Root user",
  user: "User",
  group: "Group",
  role: "Role",
  policy: "Policy",
  admin_access: "Full control",
  instance: "EC2 instance",
  function: "Lambda function",
  load_balancer: "Load balancer",
  bucket: "S3 bucket",
  database: "Database",
  secret: "Secret",
  table: "DynamoDB table",
  key: "Encryption key",
  security_group: "Security group",
  subnet: "Subnet",
  vpc: "VPC",
};
export const kindLabel = (kind: string): string => NODE_KIND_LABEL[kind] ?? kind.replaceAll("_", " ");

const EDGE_TEXT: Record<string, string> = {
  member_of: "is a member of",
  has_policy: "has the policy",
  bounded_by: "is limited by the boundary",
  can_assume: "can assume",
  administers: "has",
  escalates_to: "can gain",
  controls: "can run code on",
  runs_as: "runs with",
  can_read: "can read",
  can_write: "can write to",
  can_administer: "can change the settings of",
  can_decrypt: "can decrypt with",
  reaches: "can connect to",
  uses_security_group: "uses",
  in_subnet: "is in",
  in_vpc: "is in",
};
/** The relationship in words, between the two names. An unconfirmed one never reads as a fact. */
export const edgeText = (e: Pick<GraphEdge, "kind" | "state">): string => {
  const t = EDGE_TEXT[e.kind] ?? e.kind.replaceAll("_", " ");
  if (e.state === "confirmed") return t;
  return t.startsWith("can ") ? t.replace("can ", "may be able to ") : `possibly ${t}`;
};

const AREAS: Record<string, string> = {
  regions: "Regions",
  size: "Everything in the account",
  identities: "Users, roles and policies",
  identity_policies: "Policies of some users or roles",
  last_used: "When permissions were last used",
  credentials: "Passwords, MFA and access keys",
  buckets: "S3 buckets",
  secrets: "Secrets",
  tables: "DynamoDB tables",
  databases: "Databases",
  keys: "Encryption keys",
  instances: "EC2 instances",
  instance_roles: "Roles of EC2 instances",
  security_groups: "Security groups",
  routes: "Subnet routes",
  network_acls: "Network ACLs",
  functions: "Lambda functions",
  load_balancers: "Load balancers",
  load_balancer_targets: "What stands behind load balancers",
  public_access: "Public access checks",
};
export const areaLabel = (area: string): string => AREAS[area] ?? area.replaceAll("_", " ");

const REASONS: Record<string, string> = {
  policy_not_read: "at least one policy was not read",
  limited_to_selected_regions: "this connection scans only selected regions",
  not_collected: "scans do not read this yet",
  role_not_found: "a role that is in use was not in the list",
  check_not_assessed: "at least one check gave no result",
  scan_again: "the last scan is from an older version; scan the account again",
};
export const reasonText = (reason: string): string => REASONS[reason] ?? commonReason(reason);

/** The unread areas of an account, one line per area and reason, with the regions together. */
export function gapLines(a: GraphAccount): string[] {
  if (a.notAssessed) return [`Not assessed: ${reasonText(a.notAssessed)}.`];
  const groups = new Map<string, { gap: GraphGap; regions: string[] }>();
  for (const g of a.gaps) {
    const key = `${g.area}|${g.reason}`;
    const group = groups.get(key) ?? { gap: g, regions: [] };
    if (g.region) group.regions.push(g.region);
    groups.set(key, group);
  }
  const lines = [...groups.values()].map(({ gap, regions }) =>
    `${areaLabel(gap.area)}: ${reasonText(gap.reason)}${regions.length > 0 ? ` (${regions.join(", ")})` : ""}.`);
  if (a.organizationPolicies === "not_evaluated") lines.push("Policies set by your AWS organization are not taken into account, so real access may be smaller than shown.");
  return lines;
}

/** What an empty result means, given what was read. */
export function emptyText(accounts: GraphAccount[], none: { title: string; description: string }): { title: string; description: string } {
  if (accounts.length === 0) return { title: "No connected AWS accounts", description: "Connect an AWS account and scan it to see it here." };
  if (accounts.every((a) => a.notAssessed)) return { title: "Not assessed yet", description: "No current scan has read these AWS accounts for this page. A complete scan by the built-in AWS engine is needed." };
  if (accounts.some((a) => a.notAssessed || a.gaps.length > 0)) return { title: `${none.title} so far`, description: "This does not mean there are none: parts of your accounts were not read. They are listed on this page." };
  return none;
}

export const SENSITIVITY_LABEL: Record<string, string> = { high: "Sensitive data", medium: "Medium sensitivity", low: "Low sensitivity", unknown: "Sensitivity unknown" };

export const ADMIN_LABEL: Record<Identity["admin"], string> = { yes: "Full control", no: "Limited", unknown: "Not known" };

export function suggestionText(s: Suggestion): { title: string; description: string } {
  switch (s.kind) {
    case "replace_admin":
      return { title: "Replace full control", description: "It has full control of the account but has used only these services. Give it a policy for these services instead." };
    case "unused_services":
      return { title: "Remove unused services", description: "AWS has no record of it using these services. The policy below denies them. It can only take access away." };
    case "unused_recently":
      return { title: "Review services not used for 90 days", description: "Ask the owner whether these are still needed." };
    case "limit_resources":
      return { title: "Name the resources", description: "It may use these services on every resource in the account. List the ones it needs instead." };
  }
  return { title: s.kind.replaceAll("_", " "), description: "" };
}

export function serviceUse(s: ServiceAccess, known: boolean): string {
  if (!known || !s.tracked) return "Not known";
  return s.lastUsed || "No use on record";
}
