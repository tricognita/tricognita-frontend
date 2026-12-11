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
