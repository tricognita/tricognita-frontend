import { REFUSAL_MESSAGES } from "./identity-refusal";

/**
 * The words for each sign-in failure the server can return. The same message is used whether
 * or not the email exists, so this cannot be used to find out who has an account.
 */
export function loginErrorMessage(code: unknown, retryAfter: string | null): string {
  switch (code) {
    case "invalid_credentials":
      return "The email or password is incorrect.";
    case "invalid_mfa_code":
      // The server does not say whether a refused code was wrong, already used or expired (on purpose).
      return "That code was not accepted. Codes change every 30 seconds and each can be used once: enter the current code from your authenticator app. If it keeps failing, check that your phone's time is set automatically.";
    case "sso_required":
      return "Your organisation signs in with single sign-on only. Choose Sign in with SSO below.";
    case "tenant_suspended":
      return REFUSAL_MESSAGES.tenant_suspended;
    case "recovery_locked":
      return "Too many recovery codes were not accepted, so recovery is paused for 15 minutes. You can still use a code from your authenticator app, or ask an administrator of your organisation to reset your two-step sign-in.";
    case "rate_limited": {
      const secs = Number(retryAfter);
      return Number.isFinite(secs) && secs > 0
        ? `Too many sign-in attempts. Try again in ${secs >= 90 ? `${Math.ceil(secs / 60)} minutes` : `${Math.ceil(secs)} seconds`}.`
        : "Too many sign-in attempts. Try again in a few minutes.";
    }
    case "invalid_email":
    case "invalid_password":
      return "Enter your work email and a password of at least 8 characters.";
    default:
      return "Sign-in is unavailable right now. Try again in a moment.";
  }
}

/** The words for a single sign-on result. The argument may come from the address bar, so it is never shown. */
export function ssoErrorMessage(code: unknown): string | null {
  switch (code) {
    case null:
    case undefined:
    case "mfa":
      return null;
    case "sso_not_found":
      return "Single sign-on is not set up for that organisation.";
    case "invalid_organisation":
      return "Enter your organisation name.";
    case "organisation_name_only":
      return "Enter your organisation name, not an email address. Your administrator can tell you the name.";
    case "cancelled":
      return "Single sign-on was cancelled or refused at your identity provider.";
    case "expired":
    case "sso_expired":
      return "That sign-in attempt expired. Start single sign-on again.";
    case "sso_invalid_mfa_code":
      return "That code was not accepted. Start single sign-on again and enter a new code from your authenticator app.";
    case "rate_limited":
      return "Too many sign-in attempts. Try again in a few minutes.";
    case "failed":
    case "sso_failed":
      return "Single sign-on did not complete. Only people who already have an account can sign in this way. Try again, or ask an administrator of your organisation.";
    default:
      return "Single sign-on is unavailable right now. Try again in a moment.";
  }
}
