export const BASE = process.env.E2E_BASE_URL!;
export const API = process.env.E2E_API_URL!;
export const PLATFORM_EMAIL = process.env.E2E_PLATFORM_EMAIL ?? "platform.admin@e2e.test";
export const PLATFORM_BOOT_PW = process.env.E2E_PLATFORM_BOOT_PW ?? "";
export const SESSION_SECRET_FOR_EXPIRY_TEST = process.env.SENTINEL_JIT_SECRET ?? "";
export const INTERNAL_KEY = process.env.INTERNAL_SERVICE_KEY ?? "";

/** Synthetic, local-only credentials. Never valid anywhere else. */
export const PERSONA_PW = "E2e!Persona-Pw-2026-x";
export const NEW_PW = "E2e!Rotated-Pw-2026-y";

export const TENANT_A = { slug: "e2e-acme", name: "E2E Acme (synthetic)" };
export const TENANT_B = { slug: "e2e-globex", name: "E2E Globex (synthetic)" };
