import * as OTPAuth from "otpauth";
import fs from "node:fs";
import { createHash } from "node:crypto";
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
  const first = step;
  let waitMs = 0;
  // Loop on the WALL clock, not the timer: setTimeout runs on the monotonic clock, and when the wall clock is stepped
  // back while we sleep (WSL2 corrects its clock in jumps; measured -676 ms in 20 s) the timer fires before the next
  // step has begun. Generating then reused the spent step and the server rightly refused it (invalid_mfa_code):
  // spec 32 "Failure B".
  while ((opts.fresh ?? true) && prev !== undefined && step <= prev) {
    const ms = ((prev + 1) * STEP) * 1000 - Date.now() + 500;
    waitMs += Math.max(ms, 0);
    await new Promise((r) => setTimeout(r, Math.max(ms, 50)));
    step = Math.floor(Date.now() / 1000 / STEP);
  }
  lastStep.set(secret, step);
  const code = t.generate();
  if (process.env.E2E_TOTP_TRACE) {
    const id = createHash("sha256").update(secret).digest("hex").slice(0, 8);
    const genStep = Math.floor(Date.now() / 1000 / STEP);
    console.log(`[totp] id=${id} prev=${prev} step0=${first} wait=${waitMs} step=${step} genStep=${genStep} at=${new Date().toISOString()}`);
  }
  return code;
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
