/**
 * lib/custom-roles.ts: what a custom role lets its holder ask for.
 *
 * A custom role narrows the user's built-in role to a list of capabilities; every other check still applies. The rules
 * are data, contracts/custom-role-contract.json. The Go API holds the same file and makes the same decision from the
 * database on every request; this copy lets the BFF refuse before a call is forwarded, and covers the routes the BFF
 * answers itself. Edge-safe and pure.
 */
import contract from "./contracts/custom-role-contract.json";

export const CUSTOM_ROLE_CAPABILITIES: ReadonlyArray<{ id: string; label: string; base_roles: string[] }> = contract.capabilities;

/** The custom role a user holds, as the profile carries it. */
export interface HeldRole {
  base_role: string;
  capabilities: readonly string[];
  retired: boolean;
}

/** null: none held. Anything that cannot be read is a role that allows nothing, never "none". */
export function parseHeldRole(v: unknown): HeldRole | null {
  if (v === null || v === undefined) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.base_role !== "string" || r.retired !== false || !Array.isArray(r.capabilities)) {
    return { base_role: "", capabilities: [], retired: true };
  }
  return { base_role: r.base_role, capabilities: r.capabilities.map(String), retired: false };
}

/** `*` is one non-empty segment, a final `/**` is the path itself and everything beneath it. */
function pathMatches(pattern: string, path: string): boolean {
  const beneath = pattern.endsWith("/**");
  const p = (beneath ? pattern.slice(0, -3) : pattern).split("/");
  const s = path.split("/");
  if (s.length < p.length || (s.length > p.length && !beneath)) return false;
  return p.every((seg, i) => seg === s[i] || (seg === "*" && s[i] !== ""));
}

/** The role still exists, is not retired, and was made for the built-in role the user has now. */
export function customRoleUsable(role: string, held: HeldRole): boolean {
  return !held.retired && held.base_role !== "" && held.base_role === role;
}

/** The single decision, the same as customRoleAllows in the Go API. An ADMIN is never narrowed. */
export function customRoleAllows(role: string, held: HeldRole | null, method: string, path: string): boolean {
  if (!held || role === "ADMIN") return true;
  if (contract.always.some((p) => pathMatches(p, path))) return true;
  if (!customRoleUsable(role, held)) return false;
  const m = method === "HEAD" ? "GET" : method;
  const route = contract.routes.find((r) => r.method === m && pathMatches(r.path, path));
  return route !== undefined && route.any.some((c) => held.capabilities.includes(c));
}
