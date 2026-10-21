import { request, type APIRequestContext } from "@playwright/test";
import { API } from "./env";

/** Direct client for the Go API (bypasses the BFF), carrying a BFF session token as the bearer. */
export async function goClient(token?: string, headers: Record<string, string> = {}): Promise<APIRequestContext> {
  return request.newContext({
    baseURL: API,
    extraHTTPHeaders: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
  });
}
