import { callUpstream, type UpstreamCall } from "@/lib/bff-upstream";

/** The changes of the GitHub connection. The Go API requires an administrator with a second factor for each of them. */
const MAX_BODY = 16 * 1024;

export async function githubChange(path: string, method: "POST" | "PUT" | "DELETE", req?: Request, extra: Partial<UpstreamCall> = {}): Promise<Response> {
  const body = req ? await req.text() : undefined;
  return callUpstream({
    path,
    method,
    body,
    timeoutMs: 55_000,
    ...extra,
    precheck: () => (body && body.length > MAX_BODY ? Response.json({ error: "payload_too_large" }, { status: 413 }) : (extra.precheck?.() ?? null)),
  });
}

/** An installation id is a number; anything else never reaches the API. */
export const installationCheck = (id: string) => () => (/^[1-9]\d{0,15}$/.test(id) ? null : Response.json({ error: "not_found" }, { status: 404 }));
