/**
 * lib/email-format.ts: the one email-shape check used by the public sign-in route and the account routes.
 *
 * It replaces `/^[^\s@]+@[^\s@]+\.[^\s@]+$/`, which backtracks quadratically: on an address that ends in
 * whitespace and is full of dots, a 256 KB string costs about 43 seconds of CPU (CodeQL js/polynomial-redos).
 * Today this is latent rather than exploitable: the sign-in route caps its body at 2 KB, registration is
 * disabled in production, and the users route needs an administrator session. The cap and the linear check
 * remove the dependency on those mitigations, so enabling registration or removing the body cap later cannot
 * reintroduce the problem.
 *
 * Accepts exactly the strings the old pattern accepted (no whitespace, exactly one "@", a non-empty local
 * part, and a domain with a dot that has at least one character on each side), in linear time, and refuses
 * anything longer than 254 characters (the RFC 5321 limit for an address). lib/email-format.test.ts proves
 * the equivalence exhaustively for short strings.
 */
export const MAX_EMAIL_LENGTH = 254;

export function isPlausibleEmail(email: string): boolean {
  if (typeof email !== "string" || email.length > MAX_EMAIL_LENGTH) return false;
  if (/\s/.test(email)) return false;
  const at = email.indexOf("@");
  if (at < 1 || at !== email.lastIndexOf("@")) return false;
  const domain = email.slice(at + 1);
  if (domain.length < 3) return false;
  const dot = domain.indexOf(".", 1);
  return dot !== -1 && dot <= domain.length - 2;
}
