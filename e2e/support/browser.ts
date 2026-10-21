import fs from "node:fs";
import path from "node:path";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { newClient, login } from "./api";
import { PERSONAS, PERSONA_PW } from "./personas";

export const EVIDENCE_DIR = process.env.E2E_EVIDENCE_DIR ?? path.join(__dirname, "..", "test-results", "evidence");

/** A browser context already signed in as a persona (sign-in done through the real login endpoint). */
export async function signedIn(browser: Browser, key: keyof typeof PERSONAS): Promise<{ ctx: BrowserContext; page: Page; token: string }> {
  const p = PERSONAS[key];
  const c = await newClient();
  const r = await login(c, p.email, PERSONA_PW);
  if (r.status !== 200) throw new Error(`persona ${key} cannot sign in: ${r.status}`);
  const state = await c.storageState();
  const token = state.cookies.find((x) => x.name === "trico_session")?.value ?? "";
  await c.dispose();
  const ctx = await browser.newContext({ storageState: state });
  return { ctx, page: await ctx.newPage(), token };
}

/** Screenshot of a NON-sensitive page only (never secrets, never the MFA secret). */
export async function shot(page: Page, name: string) {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, `${name}.png`), fullPage: false });
}
