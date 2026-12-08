import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";

// Same `server-only` neutralisation as lib/jit-token-sat.test.ts.
const nodeRequire = createRequire(join(process.cwd(), "package.json"));
const serverOnly = nodeRequire.resolve("server-only");
nodeRequire.cache[serverOnly] = { id: serverOnly, filename: serverOnly, loaded: true, exports: {}, children: [], paths: [] } as unknown as NodeModule;
const { getJitToken, ACTING_ISS, ACTING_AUD, ACTING_TYP } = nodeRequire("./lib/jit-token.ts") as typeof import("./jit-token");

const decode = (tok: string) => JSON.parse(Buffer.from(tok.split(".")[1], "base64url").toString("utf8"));
const SAT = 1_700_000_000;
const JTI = "0123456789abcdef0123456789abcdef";

beforeEach(() => {
  process.env.SENTINEL_JIT_SECRET = "x".repeat(48);
  process.env.SESSION_SECRET ??= "s".repeat(48);
  process.env.BOOTSTRAP_RESET_TOKEN ??= "b".repeat(32);
  process.env.SENTINEL_API_URL ??= "http://127.0.0.1:1";
  process.env.DEMO_ADMIN_PASSWORD ??= "d".repeat(16);
  delete process.env.VERCEL_OIDC_TOKEN;
});

test("the acting token is a distinct contract: iss, aud, typ, session binding, short lifetime", async () => {
  const p = decode(await getJitToken({ sub: "a@x.test", tenantId: "t1", role: "ADMIN", sat: SAT, jti: JTI, acting: true }));
  assert.equal(p.iss, "tricognita-bff");
  assert.equal(p.aud, "tricognita-identity");
  assert.equal(p.typ, "acting");
  assert.equal(p.iss, ACTING_ISS);
  assert.equal(p.aud, ACTING_AUD);
  assert.equal(p.typ, ACTING_TYP);
  assert.equal(p.sat, SAT, "bound to the session: the Go API applies the revocation, void-session and MFA checks");
  assert.equal(p.jti, JTI);
  assert.ok(p.exp - p.iat <= 120, "acting tokens live seconds, not the 15 minutes of an API token");
});

test("an ordinary API token carries none of the acting claims", async () => {
  const p = decode(await getJitToken({ sub: "a@x.test", tenantId: "t1", role: "ADMIN", sat: SAT, jti: JTI }));
  assert.equal(p.iss, undefined);
  assert.equal(p.aud, undefined);
  assert.equal(p.typ, undefined);
  assert.equal(p.exp - p.iat, 900);
});

test("the acting contract values match the Go API constants (api/identity_scope.go)", () => {
  // Pinned here and in the Go tests (identity_acting_contract_test.go): change both together.
  assert.deepEqual([ACTING_ISS, ACTING_AUD, ACTING_TYP], ["tricognita-bff", "tricognita-identity", "acting"]);
});
