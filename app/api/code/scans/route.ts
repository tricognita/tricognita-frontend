import { callUpstream } from "@/lib/bff-upstream";
import { MAX_UPLOAD_BYTES, isCodeScan, isObj } from "@/lib/api/code-scans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** GET /api/code/scans: the newest code scans of the session's tenant. */
export async function GET(): Promise<Response> {
  return callUpstream({ path: "/api/code/scans", validate: (b) => (isObj(b) && Array.isArray(b.scans) ? null : "missing scans") });
}

/** POST /api/code/scans?name=: one file or zip file as the body. The API reads it in memory and does not keep it. */
export async function POST(req: Request): Promise<Response> {
  const name = new URL(req.url).searchParams.get("name") ?? "";
  const declared = Number(req.headers.get("content-length") ?? 0);
  const body = declared > MAX_UPLOAD_BYTES ? null : await req.arrayBuffer();
  const tooLarge = body === null || body.byteLength > MAX_UPLOAD_BYTES;
  return callUpstream({
    path: `/api/code/scans?${new URLSearchParams({ name })}`,
    method: "POST",
    timeoutMs: 55_000,
    contentType: "application/octet-stream",
    bytes: body ?? undefined,
    precheck: () => (tooLarge ? Response.json({ error: "payload_too_large" }, { status: 413 }) : null),
    validate: (b) => (isCodeScan(b) ? null : "missing scan"),
  });
}
