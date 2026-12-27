import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { ApiError } from "./client";
import {
  BUILTIN_FRAMEWORK_OPTIONS,
  downloadEvidencePackage,
  evidencePackageErrorText,
  evidencePackageFallbackName,
  safeFilenameFromDisposition,
  validateEvidencePackageFramework,
} from "./evidence-package";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("framework validation accepts built-in ids and UUIDs, and rejects empty or unsafe values", () => {
  assert.ok(BUILTIN_FRAMEWORK_OPTIONS.length > 0);
  assert.deepEqual(validateEvidencePackageFramework("SOC2"), { ok: true, value: "SOC2" });
  assert.deepEqual(validateEvidencePackageFramework("11111111-1111-4111-8111-111111111111"), {
    ok: true,
    value: "11111111-1111-4111-8111-111111111111",
  });
  assert.equal(validateEvidencePackageFramework("").ok, false);
  assert.equal(validateEvidencePackageFramework("../etc").ok, false);
  assert.equal(validateEvidencePackageFramework("a".repeat(129)).ok, false);
  assert.equal(validateEvidencePackageFramework("SOC2\0").ok, false);
});

test("filenames stay safe and fall back cleanly", () => {
  assert.equal(safeFilenameFromDisposition('attachment; filename="evidence-package-SOC2.zip"', "fallback.zip"), "evidence-package-SOC2.zip");
  assert.equal(safeFilenameFromDisposition('attachment; filename="../bad.zip"', "fallback.zip"), "fallback.zip");
  assert.equal(safeFilenameFromDisposition(null, "fallback.zip"), "fallback.zip");
  assert.equal(evidencePackageFallbackName("SOC 2!"), "evidence-package-SOC2.zip");
});

test("API refusals map to plain words", () => {
  assert.match(evidencePackageErrorText(new ApiError(400, "x", "framework_required")), /Choose a framework/);
  assert.match(evidencePackageErrorText(new ApiError(404, "x", "framework_not_found")), /not found/);
  assert.match(evidencePackageErrorText(new ApiError(500, "x", "evidence_read_failed")), /could not be read/);
  assert.match(evidencePackageErrorText(new ApiError(503, "x", "audit_unavailable")), /audit log is unavailable/);
  assert.match(evidencePackageErrorText(new ApiError(403, "x")), /do not have permission/);
});

test("downloadEvidencePackage refreshes once on 401, never on 403, and rejects bad or empty responses", async () => {
  const calls: string[] = [];
  let n = 0;
  globalThis.fetch = (async (u: string | URL) => {
    const url = String(u);
    calls.push(url);
    if (url === "/api/auth/refresh") return new Response("{}", { status: 200 });
    n += 1;
    return n === 1
      ? new Response("{}", { status: 401 })
      : new Response(new Uint8Array([80, 75, 3, 4]), {
          status: 200,
          headers: {
            "Content-Type": "application/zip",
            "Content-Disposition": 'attachment; filename="evidence-package-SOC2.zip"',
          },
        });
  }) as typeof fetch;

  const dl = await downloadEvidencePackage("SOC2");
  assert.deepEqual(calls, ["/api/compliance/evidence-package?framework=SOC2", "/api/auth/refresh", "/api/compliance/evidence-package?framework=SOC2"]);
  assert.equal(dl.filename, "evidence-package-SOC2.zip");
  assert.equal(dl.blob.size, 4);

  calls.length = 0;
  globalThis.fetch = (async (u: string | URL) => {
    calls.push(String(u));
    return Response.json({ error: "forbidden" }, { status: 403 });
  }) as typeof fetch;
  await assert.rejects(() => downloadEvidencePackage("SOC2"), (e: ApiError) => e.status === 403);
  assert.deepEqual(calls, ["/api/compliance/evidence-package?framework=SOC2"]);

  globalThis.fetch = (async () =>
    new Response("not a zip", { status: 200, headers: { "Content-Type": "text/plain" } })) as typeof fetch;
  await assert.rejects(() => downloadEvidencePackage("SOC2"), (e: ApiError) => e.status === 502);

  globalThis.fetch = (async () =>
    new Response(new Uint8Array(0), { status: 200, headers: { "Content-Type": "application/zip" } })) as typeof fetch;
  await assert.rejects(() => downloadEvidencePackage("SOC2"), (e: ApiError) => e.status === 502);

  globalThis.fetch = (async () => Response.json({ error: "framework_not_found" }, { status: 404 })) as typeof fetch;
  await assert.rejects(
    () => downloadEvidencePackage("SOC2"),
    (e: ApiError) => e.status === 404 && e.code === "framework_not_found",
  );
});
