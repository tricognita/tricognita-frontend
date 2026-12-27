/** BFF route for auditor evidence packages: auth, role check, param check, streaming ZIP and refusals. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { downloadEvidencePackageRoute } from "@/app/api/compliance/evidence-package/handlers";
import { EVIDENCE_PACKAGE_PATH } from "@/lib/evidence-package";
import type { UpstreamDeps, UpstreamSession } from "@/lib/bff-upstream";

type Call = { url: string; init: RequestInit };
function deps(session: UpstreamSession | null, answer: () => Response, calls: Call[] = []): UpstreamDeps {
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
const req = (qs = "") => new Request(`http://localhost${EVIDENCE_PACKAGE_PATH}${qs}`);
const auditor: UpstreamSession = { email: "auditor@example.com", tenantId: "t1", role: "AUDITOR" };

test("needs a session, a role with evidence access, and a valid framework param", async () => {
  const calls: Call[] = [];
  assert.equal((await downloadEvidencePackageRoute(req("?framework=SOC2"), deps(null, () => new Response(), calls))).status, 401);
  assert.equal(
    (await downloadEvidencePackageRoute(req("?framework=SOC2"), deps({ ...auditor, role: "DESIGNER" }, () => new Response(), calls))).status,
    403,
  );
  const missing = await downloadEvidencePackageRoute(req(), deps(auditor, () => new Response(), calls));
  assert.equal(missing.status, 400);
  assert.equal(((await missing.json()) as { error?: string }).error, "framework_required");

  const bad = await downloadEvidencePackageRoute(req("?framework=../x"), deps(auditor, () => new Response(), calls));
  assert.equal(bad.status, 400);
  assert.equal(((await bad.json()) as { error?: string }).error, "invalid_framework");
  assert.equal(calls.length, 0);
});

test("streams the ZIP archive with safe headers and its filename", async () => {
  const calls: Call[] = [];
  const bytes = new Uint8Array([80, 75, 3, 4, 1, 2]);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  const res = await downloadEvidencePackageRoute(
    req("?framework=SOC2"),
    deps(
      auditor,
      () =>
        new Response(stream, {
          status: 200,
          headers: {
            "Content-Type": "application/zip",
            "Content-Disposition": 'attachment; filename="evidence-package-SOC2.zip"',
            "Content-Length": String(bytes.byteLength),
          },
        }),
      calls,
    ),
  );
  assert.equal(res.status, 200);
  assert.equal(calls[0].url, "http://api.test/api/compliance/evidence-package?framework=SOC2");
  assert.equal(res.headers.get("Content-Type"), "application/zip");
  assert.equal(res.headers.get("Content-Disposition"), 'attachment; filename="evidence-package-SOC2.zip"');
  assert.equal(res.headers.get("Content-Length"), String(bytes.byteLength));
  assert.equal(res.headers.get("Cache-Control"), "private, no-store");
  assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), bytes);
});

test("rejects non-ZIP or empty upstream responses and relays refusals safely", async () => {
  const nonZip = await downloadEvidencePackageRoute(
    req("?framework=SOC2"),
    deps(auditor, () => new Response("nope", { status: 200, headers: { "Content-Type": "text/plain" } })),
  );
  assert.equal(nonZip.status, 502);

  const empty = await downloadEvidencePackageRoute(
    req("?framework=SOC2"),
    deps(auditor, () => new Response(null, { status: 200, headers: { "Content-Type": "application/zip" } })),
  );
  assert.equal(empty.status, 502);

  const notFound = await downloadEvidencePackageRoute(
    req("?framework=SOC2"),
    deps(auditor, () => Response.json({ error: "framework_not_found" }, { status: 404 })),
  );
  assert.equal(notFound.status, 404);
  assert.equal(((await notFound.json()) as { error?: string }).error, "framework_not_found");

  const originGate = await downloadEvidencePackageRoute(
    req("?framework=SOC2"),
    deps(auditor, () => Response.json({ error: "direct_access_denied" }, { status: 403 })),
  );
  assert.equal(originGate.status, 502);

  const serverErr = await downloadEvidencePackageRoute(
    req("?framework=SOC2"),
    deps(auditor, () => Response.json({ error: "evidence_read_failed", detail: "secret" }, { status: 500 })),
  );
  assert.equal(serverErr.status, 500);
  const body = (await serverErr.json()) as Record<string, unknown>;
  assert.equal("detail" in body, false);
});
