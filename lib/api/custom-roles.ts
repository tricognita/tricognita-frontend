/** Browser side of custom roles: the wire shapes and the words for each refusal. */
import { NotImplementedError } from "@/lib/data/types";
import { ApiError, apiGet, apiSend } from "./client";

export interface CustomRole {
  id: string;
  name: string;
  baseRole: string;
  capabilities: string[];
  holders: number;
}

export interface CustomRolePerson {
  userId: string;
  email: string;
  name: string;
  role: string;
  customRoleId: string | null;
  customRoleName: string;
  /** The custom role no longer fits the person's built-in role: everything is refused until it is changed. */
  blocked: boolean;
}

export interface CustomRoleState {
  roles: CustomRole[];
  people: CustomRolePerson[];
}

type Wire = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : "");
const unreadable = () => new Error("The custom roles could not be read.");

export function parseCustomRoles(body: unknown): CustomRoleState {
  const { roles, people } = (body ?? {}) as Wire;
  if (!Array.isArray(roles) || !Array.isArray(people)) throw unreadable();
  return {
    roles: (roles as Wire[]).map((r) => {
      if (typeof r.id !== "string" || typeof r.base_role !== "string" || !Array.isArray(r.capabilities) || typeof r.holders !== "number") throw unreadable();
      return { id: r.id, name: str(r.name), baseRole: r.base_role, capabilities: r.capabilities.map(String), holders: r.holders };
    }),
    people: (people as Wire[]).map((p) => {
      if (typeof p.user_id !== "string" || typeof p.email !== "string" || typeof p.role !== "string" || typeof p.blocked !== "boolean") throw unreadable();
      return {
        userId: p.user_id, email: p.email, name: str(p.name), role: p.role,
        customRoleId: typeof p.custom_role_id === "string" ? p.custom_role_id : null, customRoleName: str(p.custom_role_name), blocked: p.blocked,
      };
    }),
  };
}

const WHAT = "custom roles";
const PATH = "/api/custom-roles";
const send = async (method: "POST" | "PUT", path: string, body?: unknown) => parseCustomRoles(await apiSend(method, `${PATH}${path}`, WHAT, body));

export const fetchCustomRoles = async () => parseCustomRoles(await apiGet(PATH, WHAT));
export const createCustomRole = (r: { name: string; baseRole: string; capabilities: string[] }) =>
  send("POST", "", { name: r.name, base_role: r.baseRole, capabilities: r.capabilities });
export const editCustomRole = (id: string, r: { name: string; capabilities: string[] }) =>
  send("PUT", `/${encodeURIComponent(id)}`, { name: r.name, capabilities: r.capabilities });
export const retireCustomRole = (id: string) => send("POST", `/${encodeURIComponent(id)}/retire`);
export const assignCustomRole = (userId: string, roleId: string | null) => send("PUT", `/people/${encodeURIComponent(userId)}`, { role_id: roleId });

const SENTENCES: Record<string, string> = {
  invalid_name: "Use a name of 2 to 60 characters that is not the name of a built-in role.",
  invalid_capabilities: "Choose at least one thing the role can do.",
  name_taken: "Another custom role already has this name.",
  role_in_use: "Someone still has this role. Change their role under People first.",
  role_retired: "This role has been retired. Reload the page.",
  base_role_mismatch: "This person's built-in role has changed. Reload the page and choose again.",
  not_found: "That role or person no longer exists. Reload the page.",
  organisation_admin_only: "Only an administrator of the organisation can manage custom roles.",
  mfa_required: "Custom roles need two-step verification on your current sign-in. Set it up under Account security, then sign in again.",
};

export function customRoleError(e: unknown): string {
  if (e instanceof NotImplementedError) return "Custom roles are not available on this deployment yet.";
  const known = e instanceof ApiError && e.code ? SENTENCES[e.code] : undefined;
  return known ?? "This could not be completed. Reload the page to check what was saved, then try again.";
}
