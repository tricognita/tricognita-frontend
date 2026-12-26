import { GO_API } from "@/lib/jit-secret";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 1024 * 1024;
const answer = (error: string, status: number) => Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });

/**
 * POST /api/integrations/github/webhook: deliveries from GitHub. No session of any kind: the credential is the signature
 * of the body, which the Go API verifies over the exact bytes before it reads them. This route only passes the bytes and
 * the four headers on, and trusts nothing in them.
 */
export async function POST(req: Request): Promise<Response> {
  const signature = req.headers.get("x-hub-signature-256") ?? "";
  if (!/^sha256=[0-9a-f]{64}$/.test(signature)) return answer("invalid_signature", 401);
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BYTES) return answer("payload_too_large", 413);
  const body = await req.arrayBuffer();
  if (body.byteLength > MAX_BYTES) return answer("payload_too_large", 413);
  try {
    const res = await fetch(`${GO_API}/api/webhooks/github`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Hub-Signature-256": signature,
        "X-GitHub-Event": req.headers.get("x-github-event") ?? "",
        "X-GitHub-Delivery": req.headers.get("x-github-delivery") ?? "",
      },
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(9_000), // GitHub waits ten seconds
    });
    return new Response(await res.text(), { status: res.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  } catch {
    return answer("backend_unreachable", 502);
  }
}
