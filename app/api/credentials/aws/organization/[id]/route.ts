import { callUpstream } from "@/lib/bff-upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

// The member accounts of a connected account's AWS Organization. Administrators only: the edge enforces it for both
// methods (lib/api-authz.ts) and the Go API checks again, with a second factor.

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
type Ctx = { params: Promise<{ id: string }> };

const path = (id: string) => `/api/credentials/aws/organization/${encodeURIComponent(id)}`;
const badId = (id: string): Response | null =>
  /^[0-9a-fA-F-]{16,64}$/.test(id) ? null : Response.json({ error: "invalid_id" }, { status: 400 });

export async function GET(_req: Request, ctx: Ctx): Promise<Response> {
  const { id } = await ctx.params;
  return callUpstream({
    path: path(id),
    precheck: () => badId(id),
    validate: (b) => (isObj(b) && typeof b.state === "string" ? null : "missing organization state"),
  });
}

/** POST { account_ids }: connect 1 to 20 member accounts and queue a scan of each. */
export async function POST(req: Request, ctx: Ctx): Promise<Response> {
  const { id } = await ctx.params;
  const raw = await req.text();
  let ids: unknown;
  try {
    ids = raw.length <= 2_000 ? (JSON.parse(raw) as { account_ids?: unknown } | null)?.account_ids : undefined;
  } catch {
    ids = undefined;
  }
  const ok = Array.isArray(ids) && ids.length >= 1 && ids.length <= 20 && ids.every((x) => typeof x === "string" && /^\d{12}$/.test(x));
  return callUpstream({
    path: path(id),
    method: "POST",
    contentType: "application/json",
    body: JSON.stringify({ account_ids: ok ? ids : [] }),
    // Each account is connected and tested in turn; the API gives up at 120 seconds.
    timeoutMs: 115_000,
    precheck: () =>
      badId(id) ??
      (ok ? null : Response.json({ error: "invalid_account_ids", message: "Choose 1 to 20 AWS accounts." }, { status: 400 })),
    validate: (b) => (isObj(b) && Array.isArray(b.results) ? null : "missing per-account results"),
  });
}
