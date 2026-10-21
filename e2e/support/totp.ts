import * as OTPAuth from "otpauth";
import fs from "node:fs";
import path from "node:path";

// The server refuses a code whose 30s step was already used, so the last used step is remembered
// across processes (a file), not only in memory.
const FILE = path.join(__dirname, "..", ".auth", "mfa-steps.json");
const lastStep = {
  get(k: string): number | undefined { try { return JSON.parse(fs.readFileSync(FILE, "utf8"))[k]; } catch { return undefined; } },
  set(k: string, v: number) {
    let cur: Record<string, number> = {};
    try { cur = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch { /* first use */ }
    cur[k] = v;
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(cur), { mode: 0o600 });
  },
};
const STEP = 30;

/** Current TOTP for a base32 secret. Waits for a fresh 30s step if this secret already
 *  produced a code in the current one (the server rejects replay of a used step). */
export async function totp(secret: string, opts: { fresh?: boolean } = {}): Promise<string> {
  const t = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret), digits: 6, period: STEP, algorithm: "SHA1" });
  let step = Math.floor(Date.now() / 1000 / STEP);
  const prev = lastStep.get(secret);
  if ((opts.fresh ?? true) && prev !== undefined && step <= prev) {
    const waitMs = ((prev + 1) * STEP) * 1000 - Date.now() + 500;
    await new Promise((r) => setTimeout(r, Math.max(waitMs, 0)));
    step = Math.floor(Date.now() / 1000 / STEP);
  }
  lastStep.set(secret, step);
  return t.generate();
}

/** A syntactically valid code that is certainly not the current one. */
export function wrongCode(secret: string): string {
  const t = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret), digits: 6, period: STEP });
  const now = Date.now();
  const valid = new Set([-STEP, 0, STEP, 2 * STEP, -2 * STEP].map((d) => t.generate({ timestamp: now + d * 1000 })));
  for (let n = 111111; ; n += 7919) {
    const c = String(n % 1_000_000).padStart(6, "0");
    if (!valid.has(c)) return c;
  }
}
