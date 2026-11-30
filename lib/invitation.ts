/**
 * lib/invitation.ts: environment-specific invitation links and an explicit delivery state (RC-3 P0-5).
 *
 * The link used to be the production host written into the message text, so a staging invitation pointed at
 * production, and a failed or unconfigured send was swallowed (`.catch(() => {})`), leaving the administrator
 * believing the person had been invited. Now:
 *   - the sign-in address comes from APP_BASE_URL, set per environment; when it is missing or invalid NO message is
 *     sent (fail closed: never mail a link to the wrong host) and the state is "not_configured";
 *   - every attempt ends in a closed state: sent | failed | not_configured, with a reason code from a fixed set and
 *     never the provider's error text;
 *   - the sign-in link is returned to the administrator whenever it is known, so it can be copied and sent by hand.
 * Pure and injectable; it never throws.
 */

export type InvitationStatus = "sent" | "failed" | "not_configured";
export type InvitationReason = "app_base_url_missing" | "app_base_url_invalid" | "email_not_configured" | "email_send_failed";

export interface InvitationOutcome {
  status: InvitationStatus;
  reason?: InvitationReason;
  /** The sign-in address to share by hand; present whenever APP_BASE_URL is valid. */
  link?: string;
}

type Env = Record<string, string | undefined>;

export function resolveAppBaseUrl(env: Env): { ok: true; url: string } | { ok: false; reason: "app_base_url_missing" | "app_base_url_invalid" } {
  const raw = (env.APP_BASE_URL ?? "").trim();
  if (!raw) return { ok: false, reason: "app_base_url_missing" };
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: "app_base_url_invalid" };
  }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  const production = env.NODE_ENV === "production";
  // https everywhere except a developer's own machine; credentials, query and fragment never belong in a base URL.
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local && !production)) return { ok: false, reason: "app_base_url_invalid" };
  if (u.username || u.password || u.search || u.hash || (u.pathname !== "/" && u.pathname !== "")) return { ok: false, reason: "app_base_url_invalid" };
  return { ok: true, url: u.origin };
}

export interface InviteInput { name: string; email: string; role: string; invitedBy: string }
export type SendEmail = (o: { from: string; to: string[]; subject: string; text: string }) => Promise<{ ok: true } | { ok: false; reason: "not_configured" | "send_failed" }>;

export const INVITE_FROM = "info@tricognita.com";

export async function deliverInvitation(input: InviteInput, deps: { env: Env; send: SendEmail }): Promise<InvitationOutcome> {
  const base = resolveAppBaseUrl(deps.env);
  if (!base.ok) return { status: "not_configured", reason: base.reason };
  const link = `${base.url}/login`;
  try {
    const r = await deps.send({
      from: INVITE_FROM,
      to: [input.email],
      subject: "[Tricognita] You've been invited to Tricognita",
      text:
        `Hi ${input.name},\n\n${input.invitedBy} invited you to join Tricognita as ${input.role}.\n\n` +
        `Sign in at ${link}. Your administrator will give you a temporary password; you will be asked to choose your own.\n\n` +
        `If you were not expecting this, you can ignore this message.`,
    });
    if (r.ok) return { status: "sent", link };
    return { status: r.reason === "not_configured" ? "not_configured" : "failed", reason: r.reason === "not_configured" ? "email_not_configured" : "email_send_failed", link };
  } catch {
    return { status: "failed", reason: "email_send_failed", link };
  }
}
