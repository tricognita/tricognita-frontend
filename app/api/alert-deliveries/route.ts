import { callUpstream } from "@/lib/bff-upstream";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

// Tenant-visible alert delivery status. The tenant is the verified session's, minted into the JIT token by
// callUpstream; nothing from the query string names a tenant. Only the three documented parameters are forwarded,
// each re-validated, so the browser cannot smuggle anything else upstream. The Go API never returns URLs, secrets,
// payloads or provider text; the answer is relayed as the API gave it.

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const STATUSES = new Set(["pending", "in_flight", "delivered", "failed", "uncertain"]);
const CURSOR = /^[A-Za-z0-9_\-=.~]{1,512}$/;

export async function GET(req: Request): Promise<Response> {
  const sp = new URL(req.url).searchParams;
  const qs = new URLSearchParams();
  let bad: Response | null = null;

  const status = sp.get("status");
  if (status !== null && status !== "") {
    const parts = status.split(",");
    if (parts.length > STATUSES.size || !parts.every((s) => STATUSES.has(s))) {
      bad = Response.json({ error: "invalid_status" }, { status: 400 });
    } else {
      qs.set("status", Array.from(new Set(parts)).join(","));
    }
  }
  const limit = sp.get("limit");
  if (limit !== null && limit !== "") {
    const n = Number(limit);
    if (!/^\d{1,3}$/.test(limit) || n < 1 || n > 100) bad = bad ?? Response.json({ error: "invalid_limit" }, { status: 400 });
    else qs.set("limit", String(n));
  }
  const before = sp.get("before");
  if (before !== null && before !== "") {
    if (!CURSOR.test(before)) bad = bad ?? Response.json({ error: "invalid_cursor" }, { status: 400 });
    else qs.set("before", before);
  }

  const q = qs.toString();
  return callUpstream({
    path: `/api/alert-deliveries${q ? `?${q}` : ""}`,
    precheck: () => bad,
    validate: (b) => (isObj(b) && Array.isArray(b.deliveries) ? null : "missing deliveries list"),
  });
}
