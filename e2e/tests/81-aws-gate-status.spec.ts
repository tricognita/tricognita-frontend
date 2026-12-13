import { test, expect } from "@playwright/test";
import { PERSONAS, PERSONA_PW } from "../support/personas";
import { newClient, login, post } from "../support/api";

// F2 (exact contract): provider=aws is refused with 403 provider_not_enabled_in_beta while ENABLE_AWS_PROVIDER is
// unset, through the real BFF and Go API; nothing is stored. Explicit and omitted provider both default to aws.
test("F2: POST /api/credentials provider=aws (explicit, upper case) -> 403 provider_not_enabled_in_beta, no row stored", async () => {
  const c = await newClient();
  await login(c, PERSONAS.adminA.email, PERSONA_PW);
  const label = `ri-aws-probe-${Date.now()}`;
  for (const provider of ["aws", "AWS"]) {
    const r = await post(c, "/api/credentials", { provider, label, role_arn: "arn:aws:iam::123456789012:role/x", region: "ap-south-1" });
    expect(r.status, JSON.stringify(r.body)).toBe(403);
    expect(JSON.stringify(r.body)).toContain("provider_not_enabled_in_beta");
  }
  const list = JSON.stringify(await (await c.get("/api/cloud-accounts")).json());
  expect(list).not.toContain(label);
});
