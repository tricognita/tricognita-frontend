import test from "node:test";
import assert from "node:assert/strict";
import { AWS_NOT_IN_BETA, fetchAwsTrust } from "./cloud-onboarding";
import { ApiError, apiGet } from "./client";

const realFetch = globalThis.fetch;
const stub = (status: number, body: unknown) => {
  globalThis.fetch = (async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status })) as typeof fetch;
};
test.afterEach(() => { globalThis.fetch = realFetch; });

test("a 403 keeps the API's reason code, and a body-less refusal still throws without one", async () => {
  stub(403, { error: "provider_not_enabled_in_beta" });
  await assert.rejects(() => apiGet("/x", "x"), (e: unknown) => e instanceof ApiError && e.status === 403 && e.code === "provider_not_enabled_in_beta");
  stub(403, "<html>forbidden</html>");
  await assert.rejects(() => apiGet("/x", "x"), (e: unknown) => e instanceof ApiError && e.status === 403 && e.code === undefined);
  stub(401, { error: 42 });
  await assert.rejects(() => apiGet("/x", "x"), (e: unknown) => e instanceof ApiError && e.status === 401 && e.code === undefined);
});

test("AWS excluded from the beta is a stated state, not an authorisation failure", async () => {
  stub(403, { error: "provider_not_enabled_in_beta" });
  assert.deepEqual(await fetchAwsTrust(), { externalId: "", platformPrincipalArn: null, platformPrincipalError: AWS_NOT_IN_BETA });
});

test("any other refusal or failure is still an error, never silently turned into that state", async () => {
  stub(403, { error: "forbidden" });
  await assert.rejects(() => fetchAwsTrust(), (e: unknown) => e instanceof ApiError && e.code === "forbidden");
  stub(401, { error: "unauthenticated" });
  await assert.rejects(() => fetchAwsTrust(), ApiError);
  stub(503, { error: "down" });
  await assert.rejects(() => fetchAwsTrust(), ApiError);
});

test("a working API still returns the trust details", async () => {
  stub(200, { external_id: "ext-1", platform_principal_arn: "arn:aws:iam::111111111111:role/p" });
  assert.deepEqual(await fetchAwsTrust(), { externalId: "ext-1", platformPrincipalArn: "arn:aws:iam::111111111111:role/p", platformPrincipalError: undefined });
});
