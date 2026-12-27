// /api/auth/me says how this session was proven, apart from whether an authenticator is set up here. Synthetic data only.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";

const nodeRequire = createRequire(join(process.cwd(), "package.json"));
const serverOnly = nodeRequire.resolve("server-only");
nodeRequire.cache[serverOnly] = { id: serverOnly, filename: serverOnly, loaded: true, exports: {}, children: [], paths: [] } as unknown as NodeModule;

const st = { mfa: true as boolean | undefined };
mock.module("@/lib/auth", {
  namedExports: { sessionCookieName: () => "session", verifySession: async () => ({ email: "a@a.test", role: "ADMIN", tenantId: "t-a", exp: 9_999_999_999, mfa: st.mfa }) },
});
mock.module("next/headers", { namedExports: { cookies: async () => ({ get: () => ({ value: "cookie" }) }) } });
mock.module("@/lib/users", { namedExports: { findByEmail: async () => ({ plan: "enterprise", modules: [], mfaEnabled: false }) } });
mock.module("@/lib/identity-client", {
  namedExports: {
    getProfileViaGo: async () => ({ email: "a@a.test", role: "ADMIN", status: "active", plan: "enterprise", modules: [], mfaEnabled: false, sessionsValidAfter: 0 }),
    identityFailureCategory: () => "",
    isIdentityServiceUnavailable: () => false,
  },
});
mock.module("@/lib/session-live", { namedExports: { parseLiveProfile: (p: unknown) => p, decideLive: () => "ok" } });
mock.module("@/lib/token-store", { namedExports: { revokeJti: async () => {} } });

test("a session verified by the identity provider counts as verified without an authenticator here", async () => {
  const { GET } = await import("../app/api/auth/me/route");
  for (const source of ["postgres", "legacy"]) {
    process.env.IDENTITY_SOURCE = source;
    for (const mfa of [true, undefined]) {
      st.mfa = mfa;
      const body = await (await GET(new Request("http://localhost/api/auth/me"))).json();
      assert.equal(body.mfaEnabled, false, source);
      assert.equal(body.mfaVerified, mfa === true, source);
    }
  }
  delete process.env.IDENTITY_SOURCE;
});
