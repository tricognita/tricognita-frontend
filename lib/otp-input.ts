/**
 * Input rules for a 6-digit authenticator (TOTP) code, shared by sign-in and Account security.
 *
 * - Typing and pasting are both accepted; the separators apps and people insert ("123 456", "123-456") are removed.
 * - Anything that is not a code is refused as a whole: a pasted setup key, a password or other text is never turned
 *   into "the digits that happened to be in it". The field keeps its previous value and the caller explains why.
 * - At most 6 digits are kept; only exactly 6 digits may be submitted (isSubmittableCode).
 *
 * This is input hygiene only. The server is the one that verifies codes; nothing here can satisfy MFA.
 */
export const OTP_LENGTH = 6;

export type OtpInput = { ok: true; value: string } | { ok: false; reason: "not_digits" };

export function normalizeOtpInput(raw: string): OtpInput {
  const compact = raw.replace(/[\s -]/g, "");
  if (compact === "") return { ok: true, value: "" };
  if (!/^[0-9]+$/.test(compact)) return { ok: false, reason: "not_digits" };
  return { ok: true, value: compact.slice(0, OTP_LENGTH) };
}

export function isSubmittableCode(code: string): boolean {
  return /^[0-9]{6}$/.test(code);
}

export const OTP_NOT_DIGITS_HINT = "Enter the 6-digit code shown in your authenticator app (numbers only).";
