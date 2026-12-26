import { ApiError, apiGet, apiSend } from "./client";
import { isCodeScan, isObj, type CodeScan } from "./code-scans";

/** Checks of GitHub pull requests (/api/code/github). */

export interface GitHubInstallation {
  id: number;
  account: string;
  type: string;
  status: "active" | "suspended";
  created_by: string;
  created_at: string;
}

export interface MergePolicy {
  version: number;
  enabled: boolean;
  min_severity: string | null;
  rules: string[];
  updated_by: string | null;
  updated_at: string | null;
}

export interface RuleInfo {
  id: string;
  title: string;
  severity: string;
  area: string;
}

export interface GitHubOverview {
  configured: boolean;
  installations: GitHubInstallation[];
  policy: MergePolicy;
  rules: RuleInfo[];
}

export interface PullRequestCheck {
  id: string;
  repository: string;
  number: number;
  url: string;
  head_sha: string;
  status: "queued" | "publishing" | "done" | "failed" | "superseded";
  conclusion: "success" | "failure" | "neutral" | "action_required" | null;
  reason: string;
  scan_id: string | null;
  introduced: number | null;
  existing: number | null;
  overridden_by: string | null;
  override_reason: string | null;
  overridden_at: string | null;
  created_at: string;
  updated_at: string;
}

const BASE = "/api/code/github";

export const isGitHubOverview = (b: unknown): b is GitHubOverview =>
  isObj(b) && typeof b.configured === "boolean" && Array.isArray(b.installations) && Array.isArray(b.rules) &&
  isObj(b.policy) && typeof b.policy.version === "number" && typeof b.policy.enabled === "boolean" && Array.isArray(b.policy.rules);

export async function fetchGitHub(): Promise<GitHubOverview> {
  const b = await apiGet<unknown>(BASE, "The GitHub connection");
  if (!isGitHubOverview(b)) throw new Error("The GitHub connection is not readable.");
  return b;
}

export async function fetchPullRequests(): Promise<{ pull_requests: PullRequestCheck[]; more: boolean }> {
  const b = await apiGet<{ pull_requests?: unknown; more?: unknown }>(`${BASE}/pull-requests`, "The list of pull requests");
  if (!Array.isArray(b.pull_requests)) throw new Error("The list of pull requests is not readable.");
  return { pull_requests: b.pull_requests as PullRequestCheck[], more: b.more === true };
}

/** Where to install the app. Only a web address is followed. */
export async function startConnect(): Promise<string> {
  const { url } = await apiSend<{ url?: unknown }>("POST", `${BASE}/connect`, "Connecting GitHub");
  if (typeof url !== "string" || !/^https?:\/\//.test(url)) throw new Error("The address could not be read.");
  return url;
}

export const completeConnect = (state: string, code: string, installation: number) =>
  apiSend<{ account: string }>("POST", `${BASE}/connect/complete`, "Connecting GitHub", { state, code, installation_id: installation });

export const disconnect = (id: number) => apiSend<unknown>("DELETE", `${BASE}/installations/${id}`, "Disconnecting GitHub");

export async function checkRunners(id: number): Promise<CodeScan> {
  const b = await apiSend<unknown>("POST", `${BASE}/installations/${id}/runners`, "The runner check");
  if (!isCodeScan(b)) throw new Error("The result of the runner check is not readable.");
  return b;
}

export const savePolicy = (p: Pick<MergePolicy, "version" | "enabled" | "min_severity" | "rules">) =>
  apiSend<MergePolicy>("PUT", `${BASE}/policy`, "Saving the merge policy", { version: p.version, enabled: p.enabled, min_severity: p.min_severity, rules: p.rules });

export const overrideCheck = (id: string, reason: string) =>
  apiSend<unknown>("POST", `${BASE}/pull-requests/${id}/override`, "Letting the pull request through", { reason });

/** What GitHub adds to the address when it sends the person back. null when it is not a return from GitHub. */
export function connectReturn(p: URLSearchParams): { state: string; code: string; installation: number } | null {
  const state = p.get("state") ?? "";
  const code = p.get("code") ?? "";
  const id = p.get("installation_id") ?? "";
  return /^[0-9a-f]{64}$/.test(state) && code && /^[1-9]\d{0,15}$/.test(id) ? { state, code, installation: Number(id) } : null;
}

/** The state of a check in words. Only a finished check with a clean result says that nothing is blocked. */
export function checkLabel(p: Pick<PullRequestCheck, "status" | "conclusion" | "overridden_by">): string {
  if (p.status === "superseded") return "Replaced by a newer commit";
  if (p.overridden_by) return p.status === "done" ? "Let through by an administrator" : "Let through, not yet shown on GitHub";
  if (p.status === "queued") return "Waiting to be checked";
  switch (p.conclusion) {
    case "failure":
      return "Blocked by the policy";
    case "action_required":
      return p.status === "failed" ? "Could not be checked" : "Not fully checked";
    case "success":
      return "Nothing blocked";
    case "neutral":
      return p.status === "failed" ? "Could not be checked" : "For information";
    default:
      return "Not known";
  }
}

export const mayOverride = (p: Pick<PullRequestCheck, "status" | "conclusion">): boolean =>
  (p.status === "done" || p.status === "failed") && (p.conclusion === "failure" || p.conclusion === "action_required");

const SENTENCES: Record<string, string> = {
  organisation_admin_only: "Only an administrator of the organisation can change this.",
  mfa_required: "This needs two-step verification on your current sign-in. Set it up under Account security, then sign in again.",
  github_not_configured: "Pull request checks are not available on this deployment yet.",
  connection_expired: "This connection request is no longer valid. Start again with Connect GitHub.",
  github_admin_required: "GitHub did not confirm that you administer this account. Ask an owner of the GitHub organisation to connect it.",
  installation_in_use: "This GitHub installation is already connected to another organisation.",
  organisation_required: "Runners can only be checked for an active GitHub organisation.",
  github_unavailable: "GitHub refused the request or did not answer. Try again in a few minutes.",
  version_conflict: "Someone else changed the policy in the meantime. The current policy is shown now; make your change again.",
  policy_blocks_nothing: "Choose a severity or at least one rule, or switch the policy off.",
  invalid_policy: "The policy was not accepted. Check the rules you entered.",
  invalid_reason: "Give a reason of 10 to 500 characters.",
  not_blocked: "This pull request is not blocked any more. Reload the page.",
  not_found: "That item no longer exists. Reload the page.",
  busy: "Other scans are running. Try again in a moment.",
};

export function githubError(e: unknown): string {
  const known = e instanceof ApiError && e.code ? SENTENCES[e.code] : undefined;
  return known ?? "This could not be completed. Reload the page to check what was saved, then try again.";
}
