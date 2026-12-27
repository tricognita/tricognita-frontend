import { apiGet, apiSend } from "./client";

/**
 * The member accounts of a connected account's AWS Organization. `accounts` is a list only when the organization was
 * read: null means unknown, never "no accounts". A state the client does not know is an error.
 */

export const ORG_CONNECT_MAX = 20;
const STATES = ["ASSESSED", "NOT_IN_ORGANIZATION", "NOT_ASSESSED"] as const;

export interface OrgAccount {
  id: string;
  name: string;
  /** AWS's own account status. */
  status: string;
  connectable: boolean;
  connectionStatus: string | null;
}

export interface Organization {
  state: (typeof STATES)[number];
  reason: string | null;
  observedAt: string | null;
  simulated: boolean;
  accounts: OrgAccount[] | null;
}

export interface OrgResult {
  accountId: string;
  connection: string;
  verification: string | null;
  scan: string;
  reason: string | null;
}

type Wire = Record<string, unknown>;

const text = (o: Wire, key: string): string => {
  const v = o[key];
  if (typeof v !== "string") throw new Error(`The organization answer has no readable ${key}.`);
  return v;
};
const textOrNull = (o: Wire, key: string): string | null => (o[key] === null || o[key] === undefined ? null : text(o, key));

export function parseOrganization(body: unknown): Organization {
  const b = (body ?? {}) as Wire;
  const state = text(b, "state") as Organization["state"];
  if (!STATES.includes(state)) throw new Error("The organization has a state this page does not know.");
  if (state === "ASSESSED" && !Array.isArray(b.accounts)) throw new Error("The list of member accounts could not be read.");
  return {
    state,
    reason: textOrNull(b, "reason"),
    observedAt: textOrNull(b, "observed_at"),
    simulated: b.simulated === true,
    accounts:
      state !== "ASSESSED"
        ? null
        : (b.accounts as Wire[]).map((a) => ({
            id: text(a, "id"),
            name: text(a, "name"),
            status: text(a, "status"),
            connectable: a.connectable === true,
            connectionStatus: textOrNull(a, "connection_status"),
          })),
  };
}

export function parseResults(body: unknown): OrgResult[] {
  const list = ((body ?? {}) as Wire).results;
  if (!Array.isArray(list)) throw new Error("The result per account could not be read.");
  return (list as Wire[]).map((r) => ({
    accountId: text(r, "account_id"),
    connection: text(r, "connection"),
    verification: textOrNull(r, "verification"),
    scan: text(r, "scan"),
    reason: textOrNull(r, "reason"),
  }));
}

const path = (credentialId: string) => `/api/credentials/aws/organization/${encodeURIComponent(credentialId)}`;

export async function fetchOrganization(credentialId: string): Promise<Organization> {
  return parseOrganization(await apiGet<unknown>(path(credentialId), "The AWS organization"));
}

export async function connectOrgAccounts(credentialId: string, accountIds: string[]): Promise<OrgResult[]> {
  return parseResults(await apiSend<unknown>("POST", path(credentialId), "connect these accounts", { account_ids: accountIds }));
}

export const words = (code: string): string => code.replaceAll("_", " ").toLowerCase();

const NOT_ASSESSED: Record<string, string> = {
  not_scanned: "This account has not been scanned yet, so its organization has not been read.",
  access_denied: "AWS refused the read: the connection's role is not allowed to list the organization.",
  throttled: "AWS limited the requests while the organization was being read.",
  read_failed: "AWS did not return the organization.",
  too_many_accounts: "The organization has more accounts than can be read.",
  connection_changed: "The connection now points at another AWS account than the last scan read.",
};

/** What to say instead of a list, or null when the list was read. */
export function organizationNote(o: Organization): { title: string; description: string } | null {
  if (o.state === "NOT_IN_ORGANIZATION") {
    return { title: "Not part of an AWS organization", description: "This account does not belong to an organization, so it has no member accounts." };
  }
  if (o.state === "NOT_ASSESSED") {
    const why = o.reason ? NOT_ASSESSED[o.reason] ?? `Reason: ${words(o.reason)}.` : "No reason was given.";
    return { title: "Organization not assessed", description: `${why} The member accounts are unknown. Scan this account again to read them.` };
  }
  return null;
}

const CONNECTION: Record<string, string> = {
  connected: "Connected", already_connected: "Already connected", failed: "Not connected", skipped: "Skipped",
};
const VERIFICATION: Record<string, string> = {
  verified: "role verified", pending: "the scan will verify the role", failed: "role could not be verified",
};
const SCAN: Record<string, string> = {
  queued: "scan queued", already_active: "a scan is already waiting or running", not_queued: "no scan queued",
};
const REASON: Record<string, string> = {
  not_in_organization: "the account is not in the organization",
  account_not_active: "the account is not active",
  label_in_use: "another connection already uses this name",
};

export function resultText(r: OrgResult): string {
  const parts = [CONNECTION[r.connection] ?? words(r.connection)];
  if (r.verification) parts.push(VERIFICATION[r.verification] ?? words(r.verification));
  parts.push(SCAN[r.scan] ?? words(r.scan));
  return `${parts.join(", ")}.${r.reason ? ` Reason: ${REASON[r.reason] ?? words(r.reason)}.` : ""}`;
}
