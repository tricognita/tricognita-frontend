import fs from "node:fs";
import path from "node:path";
import { PERSONA_PW, TENANT_A, TENANT_B } from "./env";

export type Persona = { key: string; email: string; name: string; role: string; tenant: string };

export const PERSONAS: Record<string, Persona> = {
  adminA: { key: "adminA", email: "admin@acme.e2e.test", name: "Acme Admin", role: "ADMIN", tenant: TENANT_A.slug },
  secopsA: { key: "secopsA", email: "secops@acme.e2e.test", name: "Acme SecOps", role: "SECOPS", tenant: TENANT_A.slug },
  viewerA: { key: "viewerA", email: "viewer@acme.e2e.test", name: "Acme Viewer", role: "VIEWER", tenant: TENANT_A.slug },
  adminB: { key: "adminB", email: "admin@globex.e2e.test", name: "Globex Admin", role: "ADMIN", tenant: TENANT_B.slug },
  viewerB: { key: "viewerB", email: "viewer@globex.e2e.test", name: "Globex Viewer", role: "VIEWER", tenant: TENANT_B.slug },
};
export { PERSONA_PW };

const STATE = path.join(__dirname, "..", ".auth", "state.json");
export type State = {
  platformMfaSecret?: string;
  platformPw?: string;
  userIds?: Record<string, string>;
  mfaSecrets?: Record<string, string>;
};
export function readState(): State {
  try { return JSON.parse(fs.readFileSync(STATE, "utf8")); } catch { return {}; }
}
export function mfaSecretFor(email: string): string | undefined {
  return readState().mfaSecrets?.[email.toLowerCase()];
}
export function writeState(s: State) {
  fs.mkdirSync(path.dirname(STATE), { recursive: true });
  fs.writeFileSync(STATE, JSON.stringify(s), { mode: 0o600 });
}
