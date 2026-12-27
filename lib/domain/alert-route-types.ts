import { isPlausibleEmail, MAX_EMAIL_LENGTH } from "@/lib/email-format";

/**
 * What each alert route type needs. The Go API is the authority (API/alerts/config.go ConfigSchema
 * and API/alerts/ticket_owner.go): this table decides which fields the form shows, and the API
 * refuses anything it does not accept.
 */

export type AlertRouteType = "slack" | "webhook" | "email" | "pagerduty" | "jira" | "splunk" | "datadog" | "sentinel" | "servicenow";

export interface AlertRouteField {
  key: string;
  label: string;
  required?: boolean;
  /** Password input. Also used for delivery addresses: a webhook URL is a credential in practice. */
  secret?: boolean;
  /** Must start with https://. */
  url?: boolean;
  help?: string;
}

export interface AlertRouteTypeSpec {
  type: AlertRouteType;
  label: string;
  help?: string;
  fields: readonly AlertRouteField[];
}

/** Matches maxJiraAssigneeMapEntries, maxJiraAssigneeMapBytes, and jiraAccountIDRe in API/alerts/ticket_owner.go. */
export const JIRA_ASSIGNEE_MAP_MAX_ENTRIES = 100;
export const JIRA_ASSIGNEE_MAP_MAX_BYTES = 4096;
export const JIRA_ACCOUNT_ID_MAX_LEN = 128;
export const JIRA_ACCOUNT_ID_RE = /^[A-Za-z0-9:._-]{1,128}$/;

export interface JiraAssigneeRow {
  email: string;
  accountId: string;
}

export type AlertRouteConfigValue = string | boolean | Record<string, string>;

export interface AlertRouteConfigOptions {
  /** Optional Jira assignee map rows (omitted when empty so a masked saved map is not replaced). */
  assigneeMapRows?: readonly JiraAssigneeRow[];
  /** Optional ServiceNow assign_by_email toggle. */
  assignByEmail?: boolean;
}

const DELIVERY_HELP = "It must be a public https address. It is shown back as a host only.";
const OCSF = "Findings are sent as OCSF 1.3 events.";

export const ALERT_ROUTE_TYPES: readonly AlertRouteTypeSpec[] = [
  {
    type: "slack",
    label: "Slack incoming webhook",
    fields: [{ key: "webhook_url", label: "Delivery address (https)", required: true, secret: true, url: true, help: DELIVERY_HELP }],
  },
  {
    type: "webhook",
    label: "Generic webhook",
    fields: [
      { key: "url", label: "Delivery address (https)", required: true, secret: true, url: true, help: DELIVERY_HELP },
      { key: "secret", label: "Signing secret (optional)", secret: true, help: "If set, each message is signed so the receiver can check it." },
    ],
  },
  { type: "email", label: "E-mail", fields: [{ key: "to_email", label: "Recipient e-mail address", required: true }] },
  { type: "pagerduty", label: "PagerDuty", fields: [{ key: "routing_key", label: "Integration key", required: true, secret: true }] },
  {
    type: "jira",
    label: "Jira",
    fields: [
      { key: "base_url", label: "Jira address (https)", required: true, url: true },
      { key: "project_key", label: "Project key", required: true },
      { key: "email", label: "Account e-mail address" },
      { key: "api_token", label: "API token", secret: true },
    ],
  },
  {
    type: "servicenow",
    label: "ServiceNow",
    help: "One incident per finding. If it is still open, a work note is added instead of a second incident.",
    fields: [
      { key: "base_url", label: "Instance address (https)", required: true, url: true },
      { key: "username", label: "User name", required: true },
      { key: "password", label: "Password", required: true, secret: true, help: "Use an account that can only read and write incidents." },
    ],
  },
  {
    type: "splunk",
    label: "Splunk (HTTP Event Collector)",
    help: OCSF,
    fields: [
      { key: "base_url", label: "Collector address (https)", required: true, url: true, help: "The address only, without /services/collector." },
      { key: "hec_token", label: "Collector token", required: true, secret: true },
      { key: "index", label: "Index (optional)" },
      { key: "source", label: "Source (optional)" },
      { key: "sourcetype", label: "Source type (optional)" },
    ],
  },
  {
    type: "datadog",
    label: "Datadog logs",
    help: OCSF,
    fields: [
      { key: "base_url", label: "Log intake address (https)", required: true, url: true, help: "The intake address of your Datadog site, for example https://http-intake.logs.datadoghq.eu." },
      { key: "api_key", label: "API key", required: true, secret: true },
      { key: "service", label: "Service (optional)" },
      { key: "ddsource", label: "Source (optional)" },
      { key: "ddtags", label: "Tags (optional)" },
    ],
  },
  {
    type: "sentinel",
    label: "Microsoft Sentinel",
    help: `${OCSF} The application needs the Monitoring Metrics Publisher role on the data collection rule.`,
    fields: [
      { key: "dce_endpoint", label: "Data collection endpoint (https)", required: true, url: true },
      { key: "dcr_immutable_id", label: "Data collection rule immutable ID", required: true },
      { key: "stream_name", label: "Stream name", required: true },
      { key: "azure_tenant_id", label: "Directory (tenant) ID", required: true },
      { key: "client_id", label: "Application (client) ID", required: true },
      { key: "client_secret", label: "Client secret", required: true, secret: true },
      { key: "login_url", label: "Sign-in address (optional)", url: true, help: "Only for a national cloud." },
    ],
  },
];

export const alertRouteType = (type: string): AlertRouteTypeSpec | undefined => ALERT_ROUTE_TYPES.find((t) => t.type === type);

/** Bare e-mail check matching API/alerts/ticket_owner.go without echoing input values. */
export function isValidBareEmail(raw: string): boolean {
  const s = raw.trim();
  if (s === "" || s.length > MAX_EMAIL_LENGTH) return false;
  if (/[<>"(),;:\[\]\\\x00-\x1f\x7f]/.test(s)) return false;
  return isPlausibleEmail(s);
}

/** UTF-8 byte length of the serialized Jira assignee map JSON object. */
export function jiraAssigneeMapBytes(map: Record<string, string>): number {
  return new TextEncoder().encode(JSON.stringify(map)).length;
}

export type JiraAssigneeMapValidation =
  | { ok: true; map: Record<string, string> }
  | { ok: false; message: string };

/**
 * Validates Jira assignee map rows against API/alerts/ticket_owner.go rules.
 * Completely blank rows are ignored. Error messages never echo e-mail addresses or account IDs.
 */
export function validateJiraAssigneeRows(rows: readonly JiraAssigneeRow[]): JiraAssigneeMapValidation {
  const map: Record<string, string> = {};
  let count = 0;

  for (const row of rows) {
    const email = row.email.trim().toLowerCase();
    const accountId = row.accountId.trim();
    if (email === "" && accountId === "") continue;
    if (email === "" || accountId === "") {
      return { ok: false, message: "Each row needs both an e-mail address and a Jira account ID." };
    }
    if (!isValidBareEmail(email)) {
      return { ok: false, message: "Each e-mail address in the assignee map must be valid." };
    }
    if (!JIRA_ACCOUNT_ID_RE.test(accountId)) {
      return { ok: false, message: "Each Jira account ID must be 1 to 128 letters, digits, or : . _ -." };
    }
    if (Object.prototype.hasOwnProperty.call(map, email)) {
      return { ok: false, message: "Each e-mail address can only appear once in the assignee map." };
    }
    count += 1;
    if (count > JIRA_ASSIGNEE_MAP_MAX_ENTRIES) {
      return { ok: false, message: `The assignee map can have at most ${JIRA_ASSIGNEE_MAP_MAX_ENTRIES} entries.` };
    }
    map[email] = accountId;
  }

  if (count > 0 && jiraAssigneeMapBytes(map) > JIRA_ASSIGNEE_MAP_MAX_BYTES) {
    return { ok: false, message: `The assignee map must be at most ${JIRA_ASSIGNEE_MAP_MAX_BYTES} bytes.` };
  }
  return { ok: true, map };
}

/** The config object to send: only this type's fields, trimmed, blanks left out. Null while a field is missing or not https. */
export function buildRouteConfig(spec: AlertRouteTypeSpec, values: Record<string, string>): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const f of spec.fields) {
    const v = (values[f.key] ?? "").trim();
    if (v === "") {
      if (f.required) return null;
      continue;
    }
    if (f.url && !/^https:\/\//i.test(v)) return null;
    out[f.key] = v;
  }
  return out;
}

export type AlertRouteConfigResult =
  | { ok: true; config: Record<string, AlertRouteConfigValue> }
  | { ok: false; message: string | null };

/**
 * Builds the full alert route config payload including Jira assignee_map (only when
 * new entries are provided) and ServiceNow assign_by_email.
 */
export function buildAlertRouteConfig(
  spec: AlertRouteTypeSpec,
  values: Record<string, string>,
  options: AlertRouteConfigOptions = {},
): AlertRouteConfigResult {
  const base = buildRouteConfig(spec, values);
  if (!base) return { ok: false, message: null };
  const out: Record<string, AlertRouteConfigValue> = { ...base };

  if (spec.type === "jira" && options.assigneeMapRows && options.assigneeMapRows.length > 0) {
    const validated = validateJiraAssigneeRows(options.assigneeMapRows);
    if (!validated.ok) return { ok: false, message: validated.message };
    if (Object.keys(validated.map).length > 0) {
      out.assignee_map = validated.map;
    }
  }
  if (spec.type === "servicenow" && typeof options.assignByEmail === "boolean") {
    out.assign_by_email = options.assignByEmail;
  }
  return { ok: true, config: out };
}
