import { newClient, login, post, get, enrolMfa } from "./support/api";
import { PLATFORM_EMAIL, PLATFORM_BOOT_PW, PERSONA_PW, TENANT_A, TENANT_B } from "./support/env";
import { PERSONAS, readState, writeState } from "./support/personas";
import { seedHistory } from "./support/seed";

/**
 * Builds the synthetic world through the product's own endpoints (no SQL):
 *   bootstrap platform ADMIN -> forced password change -> MFA enrolment -> sign-in with code
 *   -> create two organisations -> invite + temp-password + forced change for each persona.
 * Idempotent: a second run finds everything in place.
 */
export default async function globalSetup() {
  if (process.env.E2E_PROBE_ONLY) return;
  const state = readState();
  // fast path: every persona can already sign in -> the world exists
  let allIn = true;
  for (const p of Object.values(PERSONAS)) {
    const probe = await newClient();
    const lr = await login(probe, p.email, PERSONA_PW);
    await probe.dispose();
    if (lr.status !== 200) { allIn = false; break; }
  }
  if (allIn) { seedHistory(TENANT_A.slug); return; }
  const c = await newClient();

  // 1. platform admin
  let r = await login(c, PLATFORM_EMAIL, PERSONA_PW, state.platformMfaSecret);
  if (r.status !== 200) {
    r = await login(c, PLATFORM_EMAIL, PLATFORM_BOOT_PW);
    if (r.status !== 200) throw new Error(`platform admin cannot sign in (${r.status} ${JSON.stringify(r.body)})`);
    const rp = await post(c, "/api/auth/reset-password", { password: PERSONA_PW });
    if (rp.status !== 200) throw new Error(`forced password change failed ${rp.status}`);
    // a password write voids every earlier session (this one included): sign in again with the new password
    r = await login(c, PLATFORM_EMAIL, PERSONA_PW);
    if (r.status !== 200) throw new Error(`platform admin cannot sign in after the forced change (${r.status})`);
  }
  // Decide from the account, not the state file: a secret saved for an earlier (since rebuilt) database is stale, and
  // trusting it skipped enrolment, so the platform session never carried the MFA claim.
  const me = await get(c, "/api/auth/me");
  if (!state.platformMfaSecret || me.body.mfaEnabled !== true) {
    state.platformMfaSecret = await enrolMfa(c);
    writeState(state);
  }
  // fresh session that carries the MFA claim (organisation creation needs it)
  await post(c, "/api/auth/logout", {});
  r = await login(c, PLATFORM_EMAIL, PERSONA_PW, state.platformMfaSecret);
  if (r.status !== 200 || r.body.mfa_required) throw new Error(`platform MFA sign-in failed ${r.status}`);

  // 2. organisations
  for (const t of [TENANT_A, TENANT_B]) {
    const tr = await post(c, "/api/admin/platform/tenants", { name: t.name, slug: t.slug });
    if (![200, 201, 409].includes(tr.status)) throw new Error(`tenant ${t.slug}: ${tr.status} ${JSON.stringify(tr.body)}`);
  }

  // 3. personas
  state.userIds = state.userIds ?? {};
  state.mfaSecrets = state.mfaSecrets ?? {};
  for (const p of Object.values(PERSONAS)) {
    const needsMfa = p.role === "ADMIN" || p.role === "SECOPS";
    const keyEmail = p.email.toLowerCase();
    const probe = await newClient();
    let lr = await login(probe, p.email, PERSONA_PW, state.mfaSecrets[keyEmail]);
    let id = state.userIds[p.key];
    if (lr.status !== 200) {
      const inv = await post(c, "/api/auth/users", { email: p.email, name: p.name, role: p.role, tenantId: p.tenant });
      id = inv.body?.user?.id as string | undefined;
      if (inv.status === 409) {
        const list = await get(c, "/api/auth/users");
        id = (list.body.users as any[]).find((u) => u.email === p.email)?.id;
      } else if (inv.status !== 201) throw new Error(`invite ${p.key}: ${inv.status} ${JSON.stringify(inv.body)}`);
      if (!id) throw new Error(`no id for ${p.key}`);
      const tmp = `Tmp!${Math.random().toString(36).slice(2)}Aa1xx`;
      const rs = await post(c, "/api/auth/admin-reset-password", { userId: id, tempPassword: tmp });
      if (rs.status !== 200) throw new Error(`temp password ${p.key}: ${rs.status} ${JSON.stringify(rs.body)}`);
      lr = await login(probe, p.email, tmp);
      if (lr.status !== 200) throw new Error(`first sign-in ${p.key}: ${lr.status}`);
      const fin = await post(probe, "/api/auth/reset-password", { password: PERSONA_PW });
      if (fin.status !== 200) throw new Error(`forced change ${p.key}: ${fin.status} ${JSON.stringify(fin.body)}`);
      lr = await login(probe, p.email, PERSONA_PW, state.mfaSecrets[keyEmail]);
      if (lr.status !== 200) throw new Error(`post-reset sign-in ${p.key}: ${lr.status}`);
    }
    const me = await get(probe, "/api/auth/me");
    id = id ?? (me.body?.id as string | undefined) ?? (me.body?.user?.id as string | undefined);
    if (id) state.userIds[p.key] = id;
    if (needsMfa && (me.body?.mfaEnabled !== true || !state.mfaSecrets[keyEmail])) {
      if (me.body?.mfaEnabled === true && id) {
        await post(c, "/api/auth/admin-reset-mfa", { userId: id, confirm: p.email });
        const rr = await login(probe, p.email, PERSONA_PW);
        if (rr.status !== 200) throw new Error(`mfa reset re-login ${p.key}: ${rr.status}`);
      }
      state.mfaSecrets[keyEmail] = await enrolMfa(probe);
    }
    await probe.dispose();
  }
  writeState(state);
  seedHistory(TENANT_A.slug); // synthetic verification history for tenant A only (tenant B stays empty)
  await c.dispose();
}
