import { callUpstream } from "@/lib/bff-upstream";
import { MAX_UPLOAD_BYTES, isObj } from "@/lib/api/code-scans";
import { isSbom } from "@/lib/api/sboms";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** GET /api/code/sboms: the newest software bills of materials of the session's tenant. */
export async function GET(): Promise<Response> {
  return callUpstream({ path: "/api/code/sboms", validate: (b) => (isObj(b) && Array.isArray(b.sboms) ? null : "missing list") });
}

/** POST /api/code/sboms?name=&file=: one document or lock file as the body. */
export async function POST(req: Request): Promise<Response> {
  const from = new URL(req.url).searchParams;
  const declared = Number(req.headers.get("content-length") ?? 0);
  const body = declared > MAX_UPLOAD_BYTES ? null : await req.arrayBuffer();
  const tooLarge = body === null || body.byteLength > MAX_UPLOAD_BYTES;
  return callUpstream({
    path: `/api/code/sboms?${new URLSearchParams({ name: from.get("name") ?? "", file: from.get("file") ?? "" })}`,
    method: "POST",
    timeoutMs: 55_000,
    contentType: "application/octet-stream",
    bytes: body ?? undefined,
    precheck: () => (tooLarge ? Response.json({ error: "payload_too_large" }, { status: 413 }) : null),
    validate: (b) => (isSbom(b) ? null : "missing document"),
  });
}
