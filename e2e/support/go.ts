import { request, type APIRequestContext } from "@playwright/test";
import { randomInt } from "node:crypto";
import { API } from "./env";

/**
 * Direct client for the Go API (bypasses the BFF), carrying a BFF session token as the bearer.
 *
 * Each context presents its own client address (RFC 5737 documentation range, via X-Real-IP from the stack's trusted
 * loopback proxy; e2e/stack/up.sh sets TRUSTED_PROXY_CIDRS=127.0.0.1/32). A direct caller is an outside party: its
 * deliberate failures (tampered, expired, wrong-signer tokens) must count against ITS address, not against the BFF's.
 * With Redis shared, Go's anomaly lock (5 auth failures/min per IP -> 15 min lock) is live, and before this every
 * direct negative test locked 127.0.0.1, i.e. the BFF itself (E2E run 3, 2026-11-09). Pass X-Real-IP to choose one.
 */
export async function goClient(token?: string, headers: Record<string, string> = {}): Promise<APIRequestContext> {
  const caller = `203.0.113.${randomInt(1, 250)}`; // .250-.254 are reserved for specs that pick an address
  return request.newContext({
    baseURL: API,
    extraHTTPHeaders: { "X-Real-IP": caller, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
  });
}
