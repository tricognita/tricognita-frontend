/** Browser side of the single sign-on settings: the wire shape, the form and the words for each refusal. */
import { ApiError } from "./client";

export interface SsoForm {
  issuer: string;
  clientId: string;
  /** Write only: the API never returns it. Empty keeps the stored one. */
  clientSecret: string;
  domains: string;
  groupClaim: string;
  /** One "group = ROLE" per line. */
  roleMapping: string;
  trustIdpMfa: boolean;
  allowUnverifiedEmail: boolean;
  enabled: boolean;
}

export interface SsoSettings {
  configured: boolean;
  redirectUri: string;
  /** What members type at sign-in. */
  organisationName: string;
  secretStored: boolean;
  /** Passwords are refused for every member. */
  ssoOnly: boolean;
  /** An administrator has signed in under the current settings, so requiring single sign-on is allowed. */
  ssoOnlyReady: boolean;
  /** Emergency access: administrators may use passwords until this time. */
  adminPasswordsUntil: string | null;
  form: SsoForm;
}

export const SSO_ROLES = ["ADMIN", "SECOPS", "AUDITOR", "VIEWER"];

export function parseSsoConfig(body: unknown): SsoSettings {
  const b = (body ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  if (typeof b.configured !== "boolean" || (b.configured && (typeof b.issuer !== "string" || !Array.isArray(b.allowed_domains)))) {
    throw new Error("The single sign-on settings could not be read.");
  }
  const mapping = (b.role_mapping ?? {}) as Record<string, unknown>;
  return {
    configured: b.configured,
    redirectUri: str(b.redirect_uri),
    organisationName: str(b.organisation),
    secretStored: b.client_secret_set === true,
    ssoOnly: b.sso_only === true,
    ssoOnlyReady: b.sso_only_ready === true,
    adminPasswordsUntil: str(b.admin_passwords_until) || null,
    form: {
      issuer: str(b.issuer),
      clientId: str(b.client_id),
      clientSecret: "",
      domains: Array.isArray(b.allowed_domains) ? b.allowed_domains.join(", ") : "",
      groupClaim: str(b.group_claim),
      roleMapping: Object.entries(mapping).map(([group, role]) => `${group} = ${str(role)}`).join("\n"),
      trustIdpMfa: b.trust_idp_mfa === true,
      allowUnverifiedEmail: b.allow_unverified_email === true,
      enabled: b.enabled === true,
    },
  };
}

/** null when a line is not "group = ROLE". Split on the last "=": directory group names contain it. */
export function parseRoleMapping(text: string): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const at = line.lastIndexOf("=");
    const group = line.slice(0, Math.max(at, 0)).trim();
    const role = line.slice(at + 1).trim().toUpperCase();
    if (!group || !SSO_ROLES.includes(role)) return null;
    out[group] = role;
  }
  return out;
}

export function ssoPayload(form: SsoForm, roleMapping: Record<string, string>) {
  return {
    issuer: form.issuer.trim(),
    client_id: form.clientId.trim(),
    ...(form.clientSecret ? { client_secret: form.clientSecret } : {}),
    allowed_domains: form.domains.split(/[\s,]+/).filter(Boolean),
    group_claim: form.groupClaim.trim(),
    role_mapping: roleMapping,
    trust_idp_mfa: form.trustIdpMfa,
    allow_unverified_email: form.allowUnverifiedEmail,
    enabled: form.enabled,
  };
}

const SENTENCES: Record<string, string> = {
  invalid_issuer: "The issuer address was not accepted. Use the https address your identity provider publishes, without a query or fragment.",
  invalid_client_id: "Enter the client ID of the application registered at your identity provider.",
  invalid_client_secret: "The client secret is too long to be valid.",
  invalid_domains: "Enter between 1 and 20 email domains, for example example.com.",
  invalid_group_claim: "The group claim name is too long.",
  invalid_role_mapping: "The role mapping was not accepted. Write one line per group: group name = ADMIN, SECOPS, AUDITOR or VIEWER.",
  client_secret_required: "Enter the client secret. A stored secret is only used with the issuer it was entered for.",
  sso_only_enabled: "Single sign-on is the only way in, so it cannot be turned off, removed or pointed at another provider. Allow passwords first.",
  sso_not_enabled: "Turn single sign-on on and save the settings first.",
  sso_not_verified: "An administrator must first sign in through single sign-on with the current settings.",
  organisation_admin_only: "Only an administrator of the organisation can manage single sign-on.",
  mfa_required: "Managing single sign-on needs two-step verification on your current sign-in. Set it up under Account security, then sign in again.",
  sso_not_available_for_platform: "Single sign-on is not available for this organisation.",
};

export function ssoSaveError(e: unknown): string {
  const known = e instanceof ApiError && e.code ? SENTENCES[e.code] : undefined;
  return known ?? "The single sign-on settings could not be reached or saved. Try again in a moment.";
}
