import { NextRequest } from "next/server";
import { readLeadsForExport, readTrimmedHighWater } from "@/lib/leads";
import { checkLimit, recordFailure, clientIpFromHeaders } from "@/lib/rate-limit";
import {
  PULL_SCHEMA, buildEnvelope, pageLeads, parseLimit, secretUsable, signEnvelope, validCursor, verifyPull,
} from "@/lib/company-os-export";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/integrations/company-os/leads?after=<cursor>&limit=<n>
 *
 * Read-only export of website enquiries for Company OS (contract: lead-pull v1). Company OS calls us; we never call it.
 * No browser, customer or admin session reaches this: the only credential is the HMAC in X-CompanyOS-Auth, which the
 * edge lets through (public in lib/api-authz.ts) and this handler verifies. Secrets are read from the environment per
 * request: COMPANYOS_PULL_SECRET (+ _PREVIOUS) authenticates the pull, COMPANYOS_INTAKE_SECRET signs each envelope.
 *
 * Authentication is checked before the query is looked at, and every authentication failure is the same 401 with the
 * same body, so the endpoint reveals nothing about which part was wrong. Failed attempts count against a per-address
 * limit; accepted pulls count against a per-endpoint limit (Company OS pulls at most once a minute).
 */
const NO_STORE = { "Cache-Control": "no-store" } as const;
const PULL_LIMIT_KEY = "companyos:pull";
const PULL_MAX_PER_MINUTE = 6;

const json = (body: unknown, status: number, extra: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { ...NO_STORE, ...extra } });

const unauthorized = () => json({ error: "unauthorized" }, 401);

export async function GET(req: NextRequest): Promise<Response> {
  const now = Date.now();
  const failKey = `companyos:authfail:${clientIpFromHeaders(req) || "unknown"}`;

  const blocked = await checkLimit(failKey, now);
  if (!blocked.allowed) return json({ error: "rate_limited" }, 429, { "Retry-After": String(blocked.retryAfterSeconds) });

  // The signature covers the DECODED query values exactly as sent; "" when absent.
  const params = req.nextUrl.searchParams;
  const afterRaw = params.get("after") ?? "";
  const limitRaw = params.get("limit");

  const pull = [process.env.COMPANYOS_PULL_SECRET, process.env.COMPANYOS_PULL_SECRET_PREVIOUS];
  if (!pull.some(secretUsable)) console.error("[company-os-export] COMPANYOS_PULL_SECRET is not set or shorter than 32 bytes");
  if (!verifyPull(req.headers.get("x-companyos-auth"), afterRaw, limitRaw ?? "", pull)) {
    await recordFailure(failKey, now);
    return unauthorized();
  }

  const pullLimit = await checkLimit(PULL_LIMIT_KEY, now, PULL_MAX_PER_MINUTE);
  if (!pullLimit.allowed) return json({ error: "rate_limited" }, 429, { "Retry-After": String(pullLimit.retryAfterSeconds) });
  await recordFailure(PULL_LIMIT_KEY, now, PULL_MAX_PER_MINUTE); // counts every accepted pull

  // Authenticated from here on, so a precise 400 is safe.
  const limit = parseLimit(limitRaw);
  if (limit === null || !validCursor(afterRaw)) return json({ error: "bad_request" }, 400);

  const intake = process.env.COMPANYOS_INTAKE_SECRET;
  if (!secretUsable(intake)) {
    console.error("[company-os-export] COMPANYOS_INTAKE_SECRET is not set or shorter than 32 bytes");
    return json({ error: "export_unavailable" }, 503);
  }

  const all = await readLeadsForExport();
  if (all === null) return json({ error: "lead_store_unavailable" }, 503);

  const trimmedHwm = await readTrimmedHighWater();
  if (trimmedHwm === null) return json({ error: "lead_store_unavailable" }, 503);

  const page = pageLeads(all, afterRaw, limit);
  // A lead newer than the caller's cursor was trimmed from the inbox before it could be pulled: say so.
  const lostSinceCursor = trimmedHwm !== "" && afterRaw < trimmedHwm;
  const t = Math.floor(Date.now() / 1000); // sign at response time, not at submission time
  return json(
    {
      schema: PULL_SCHEMA,
      leads: page.leads.map((lead) => {
        const envelope = buildEnvelope(lead);
        return { envelope, signature: signEnvelope(intake, envelope, t) };
      }),
      next_cursor: page.nextCursor,
      more: page.more,
      truncated: page.truncated || lostSinceCursor,
    },
    200,
  );
}
