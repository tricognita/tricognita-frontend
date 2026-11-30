/**
 * Recovery-code input and presentation helpers (pure, no storage). The server accepts a code in any case with or without
 * dashes; the form keeps the user's typing readable and refuses anything that can never be a code before it is sent.
 */
const ALPHABET = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{12}$/;

/** Uppercase, drop spaces and dashes. Returns the 12 bare characters, or null if the input cannot be a recovery code. */
export function normalizeRecoveryInput(raw: string): string | null {
  const s = raw.toUpperCase().replace(/[\s-]/g, "");
  return ALPHABET.test(s) ? s : null;
}

/** Live formatting while typing: XXXX-XXXX-XXXX, never longer than a code, characters outside the alphabet dropped. */
export function formatRecoveryTyping(raw: string): string {
  const s = raw.toUpperCase().replace(/[^ABCDEFGHJKLMNPQRSTUVWXYZ23456789]/g, "").slice(0, 12);
  return s.replace(/(.{4})(?=.)/g, "$1-");
}

export function isSubmittableRecovery(raw: string): boolean {
  return normalizeRecoveryInput(raw) !== null;
}

/** The text a user saves or prints. Contains the codes and a plain warning; no account identifiers. */
export function recoveryCodesDocument(codes: readonly string[], generatedAt: Date): string {
  return [
    "Tricognita two-step sign-in recovery codes",
    `Generated ${generatedAt.toISOString().slice(0, 10)}`,
    "",
    "Each code works once. Keep this list somewhere private and separate from your phone.",
    "Generating a new set makes every code on this list stop working.",
    "",
    ...codes.map((c, i) => `${String(i + 1).padStart(2, " ")}. ${c}`),
    "",
  ].join("\n");
}

/** Low-stock threshold for the status line. */
export const LOW_CODES = 3;
