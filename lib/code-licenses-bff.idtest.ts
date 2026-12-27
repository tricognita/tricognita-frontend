/** BFF routes for licence rules and SBOM licence results: session, role, MFA, body cap, query allowlist and error passthrough. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { getLicensePolicy, updateLicensePolicy } from "@/app/api/code/license-policy/handlers";
import { getSbomLicenses } from "@/app/api/code/sboms/[id]/licenses/handlers";
import { apiRequiredRoles, requiresFreshLiveness, roleMayCallApi } from "@/lib/api-authz";
import type { UpstreamDeps, UpstreamSession } from "@/lib/bff-upstream";

const ID = "11111111-1111-4111-8111-111111111111";
const POLICY_PATH = "/api/code/license-policy";
const LICENSES_PATH = `/api/code/sboms/${ID}/licenses`;

const POLICY = {
  version: 1,
  active: true,
  allowed: ["MIT"],
  forbidden: ["GPL-3.0-only"],
  review: [],
  updated_by: "admin@example.com",
  updated_at: "2026-12-20T10:00:00Z",
};

const SBOM_LICENSES = {
  sbom_id: ID,
  sbom_name: "example-app",
  unread: 0,
  policy_version: 1,
  policy_active: true,
  status: "assessed",
  total: 0,
  counts: { allowed: 0, forbidden: 0, review: 0, unknown: 0 },
  components: [],
  next_cursor: null,
};

type Call = { url: string; init: RequestInit };
function deps(role: string | null, answer: () => Response, calls: Call[] = [], mfa = false): UpstreamDeps {
  const session: UpstreamSession | null = role ? { email: "user@example.com", tenantId: "t1", role, mfa } : null;
  return {
    getSession: async () => session,
    secret: () => ({ secret: "s".repeat(40) }),
    mintToken: async () => "jit",
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return answer();
    }) as unknown as typeof fetch,
    goApi: "http://api.test",
  };
}
const ok = (body: unknown, status = 200) => () => Response.json(body, { status });
const putReq = (body: unknown) =>
  new Request(`http://bff.invalid${POLICY_PATH}`, {
    method: "PUT",
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const getReq = (query = "") => new Request(`http://bff.invalid${LICENSES_PATH}${query}`);

test("session, role and MFA checks stop unauthorised calls before Go is called", async () => {
  const calls: Call[] = [];
  assert.equal((await getLicensePolicy(deps(null, ok(POLICY), calls))).status, 401);
  assert.equal((await updateLicensePolicy(putReq({ version: 0, allowed: [], forbidden: [], review: [] }), deps(null, ok(POLICY), calls))).status, 401);
  assert.equal((await getSbomLicenses(getReq(), ID, deps(null, ok(SBOM_LICENSES), calls))).status, 401);

  for (const role of ["SECOPS", "SOC_LEAD", "VIEWER", "AUDITOR", "DEVSECOPS", "CLOUD_ENGINEER", "CLIENT", "DESIGNER"]) {
    assert.equal(
      (await updateLicensePolicy(putReq({ version: 0, allowed: ["MIT"], forbidden: [], review: [] }), deps(role, ok(POLICY), calls, true))).status,
      403,
      role,
    );
    assert.equal(roleMayCallApi(role, POLICY_PATH, "PUT"), false, role);
  }

  const noMfa = await updateLicensePolicy(
    putReq({ version: 0, allowed: ["MIT"], forbidden: [], review: [] }),
    deps("ADMIN", ok(POLICY), calls, false),
  );
  assert.equal(noMfa.status, 403);
  assert.equal(((await noMfa.json()) as { error: string }).error, "mfa_required");
  assert.equal(calls.length, 0);

  assert.equal(roleMayCallApi("DESIGNER", POLICY_PATH, "GET"), false);
  assert.equal(roleMayCallApi("DESIGNER", LICENSES_PATH, "GET"), false);
  assert.deepEqual(apiRequiredRoles(POLICY_PATH, "PUT"), ["ADMIN"]);
  assert.equal(requiresFreshLiveness(POLICY_PATH, "PUT"), true);

  for (const role of ["ADMIN", "SECOPS", "SOC_LEAD", "AUDITOR", "VIEWER"]) {
    const pr = await getLicensePolicy(deps(role, ok(POLICY)));
    assert.equal(pr.status, 200, role);
    assert.equal(pr.headers.get("Cache-Control"), "private, no-store");
    const lr = await getSbomLicenses(getReq(), ID, deps(role, ok(SBOM_LICENSES)));
    assert.equal(lr.status, 200, role);
    assert.equal(lr.headers.get("Cache-Control"), "private, no-store");
  }
});

test("only known fields and query filters travel upstream", async () => {
  const calls: Call[] = [];
  const res = await updateLicensePolicy(
    putReq({ version: 1, allowed: ["MIT"], forbidden: ["GPL-3.0-only"], review: [], tenant_id: "other" }),
    deps("ADMIN", ok({ ...POLICY, version: 2 }), calls, true),
  );
  assert.equal(res.status, 200);
  assert.equal(calls[0].url, `http://api.test${POLICY_PATH}`);
  assert.equal(calls[0].init.method, "PUT");
  assert.deepEqual(JSON.parse(calls[0].init.body as string), {
    version: 1,
    allowed: ["MIT"],
    forbidden: ["GPL-3.0-only"],
    review: [],
  });

  const lr = await getSbomLicenses(
    getReq("?status=unknown&cursor=MQ&limit=50&tenant_id=other"),
    ID,
    deps("VIEWER", ok(SBOM_LICENSES), calls),
  );
  assert.equal(lr.status, 200);
  assert.equal(calls[1].url, `http://api.test${LICENSES_PATH}?status=unknown&cursor=MQ&limit=50`);
});

test("bad input is refused here; API refusals pass through; incomplete answers fail with 502", async () => {
  const calls: Call[] = [];
  const admin = deps("ADMIN", ok(POLICY), calls, true);
  for (const body of ["nope", {}, { version: -1, allowed: [], forbidden: [], review: [] }, { version: 0, allowed: "MIT", forbidden: [], review: [] }]) {
    assert.equal((await updateLicensePolicy(putReq(body), admin)).status, 400);
  }
  assert.equal((await updateLicensePolicy(putReq("x".repeat(65 * 1024)), admin)).status, 413);
  assert.equal((await getSbomLicenses(getReq(), "bad-id", admin)).status, 400);
  assert.equal((await getSbomLicenses(getReq("?status=safe"), ID, admin)).status, 400);
  assert.equal((await getSbomLicenses(getReq("?limit=201"), ID, admin)).status, 400);
  assert.equal(calls.length, 0);

  for (const [error, status] of [
    ["version_conflict", 409],
    ["invalid_license_id", 400],
    ["overlapping_license_id", 400],
    ["too_many_license_ids", 400],
    ["mfa_required", 403],
    ["audit_unavailable", 503],
  ] as const) {
    const r = await updateLicensePolicy(
      putReq({ version: 0, allowed: ["MIT"], forbidden: [], review: [] }),
      deps("ADMIN", ok({ error }, status), [], true),
    );
    assert.equal(r.status, status, error);
    if (status < 500) {
      assert.equal(((await r.json()) as { error: string }).error, error);
    }
  }

  assert.equal((await getSbomLicenses(getReq(), ID, deps("VIEWER", ok({ error: "not_found" }, 404)))).status, 404);
  assert.equal((await getLicensePolicy(deps("ADMIN", ok({})))).status, 502);
  assert.equal((await updateLicensePolicy(putReq({ version: 0, allowed: [], forbidden: [], review: [] }), deps("ADMIN", ok({}), [], true))).status, 502);
  assert.equal((await getSbomLicenses(getReq(), ID, deps("VIEWER", ok({})))).status, 502);
});
