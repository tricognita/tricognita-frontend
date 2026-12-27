/**
 * What each alert route type needs. The Go API is the authority (api/alerts/config.go ConfigSchema): this table
 * decides which fields the form shows, and the API refuses anything it does not accept.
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
