import { ApiError, apiDelete, apiGet, apiSend } from "./client";

/**
 * Ownership rules: who owns which resources (GET and POST /api/ownership-rules, PUT and DELETE /api/ownership-rules/{id}).
 * A finding without an owner of its own belongs to the owner of its resource; the most specific rule decides.
 */

export interface OwnershipRule {
  id: string;
  account_id: string | null;
  resource_id: string | null;
  resource_name: string;
  region: string;
  resource_type: string;
  /** null: the person is no longer active. */
  owner: { id: string; name: string; email?: string } | null;
  created_at: string;
}

export interface RuleTarget {
  account_id: string;
  resource_id: string;
  region: string;
  resource_type: string;
}

export const RULES_PATH = "/api/ownership-rules";
const TARGET: Record<keyof RuleTarget, number> = { account_id: 36, resource_id: 36, region: 64, resource_type: 200 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";

export function validateRule(r: unknown): string | null {
  const ok = isObj(r) && isStr(r.id) && [r.resource_name, r.region, r.resource_type, r.created_at].every(isStr) &&
    [r.account_id, r.resource_id].every((v) => v === null || isStr(v)) &&
    (r.owner === null || (isObj(r.owner) && isStr(r.owner.id) && isStr(r.owner.name)));
  return ok ? null : "malformed ownership rule";
}

export function validateRules(b: unknown): string | null {
  if (!isObj(b) || !Array.isArray(b.rules)) return "missing list of ownership rules";
  return b.rules.map(validateRule).find((p) => p !== null) ?? null;
}

export type RulePlan = { ok: true; path: string; body?: string } | { ok: false; status: number; message: string };

/** What the BFF may send upstream: a well-formed id and only the known fields. The API decides the rest. */
export function planRuleChange(method: "POST" | "PUT" | "DELETE", id: string, input: unknown): RulePlan {
  if (method !== "POST" && !UUID.test(id)) return { ok: false, status: 404, message: "rule not found" };
  const path = method === "POST" ? RULES_PATH : `${RULES_PATH}/${id.toLowerCase()}`;
  if (method === "DELETE") return { ok: true, path };
  const invalid = (message: string): RulePlan => ({ ok: false, status: 400, message });
  if (!isObj(input) || !isStr(input.owner_id) || input.owner_id === "" || input.owner_id.length > 200) return invalid("Choose who owns the resources.");
  const body: Record<string, string> = { owner_id: input.owner_id };
  if (method === "POST") {
    for (const [k, max] of Object.entries(TARGET)) {
      const v = input[k] ?? "";
      if (!isStr(v) || v.trim().length > max || (k.endsWith("_id") && v !== "" && !UUID.test(v))) return invalid(`Invalid ${k}.`);
      if (v.trim() !== "") body[k] = v.trim();
    }
    if (Object.keys(body).length === 1) return invalid("Choose at least one of account, region, resource type or asset.");
  }
  return { ok: true, path, body: JSON.stringify(body) };
}

export async function fetchRules(): Promise<OwnershipRule[]> {
  const b = await apiGet<unknown>(RULES_PATH, "the ownership rules");
  const problem = validateRules(b);
  if (problem) throw new ApiError(502, `ownership rules: incomplete answer (${problem})`);
  return (b as { rules: OwnershipRule[] }).rules;
}
export const createRule = (owner_id: string, target: RuleTarget) => apiSend("POST", RULES_PATH, "add the rule", { owner_id, ...target });
export const changeRuleOwner = (id: string, owner_id: string) => apiSend("PUT", `${RULES_PATH}/${encodeURIComponent(id)}`, "change the owner", { owner_id });
export const deleteRule = (id: string) => apiDelete(`${RULES_PATH}/${encodeURIComponent(id)}`, "remove the rule");

/** What a rule covers, in words. */
export function ruleTargetText(r: OwnershipRule, accountName: (id: string) => string): string {
  if (r.resource_id) return `Asset: ${r.resource_name || "unnamed"}`;
  const what = r.resource_type ? `Every ${r.resource_type}` : "Everything";
  return `${what} in ${r.account_id ? accountName(r.account_id) : "every account"}${r.region ? `, ${r.region}` : ""}`;
}

export function ruleErrorText(e: unknown): string {
  const code = e instanceof ApiError ? `${e.code ?? ""} ${e.message}` : "";
  const status = e instanceof ApiError ? e.status : 0;
  if (code.includes("rule_exists")) return "There is already a rule for exactly this. Change its owner instead.";
  if (code.includes("too_many_rules")) return "Your organisation has reached the limit of 200 rules. Remove one first.";
  if (code.includes("invalid_owner")) return "That person can no longer be assigned. Choose someone else.";
  if (status === 400) return "The rule was not accepted. Check the fields and try again.";
  if (status === 401 || status === 403) return "You do not have permission to change ownership rules.";
  if (status === 404) return "This rule no longer exists. Reload the page.";
  return "We could not confirm that the change was saved. Reload to check before trying again.";
}
