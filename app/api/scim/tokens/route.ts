/** GET/POST /api/scim/tokens: the provisioning tokens. The answer to POST carries the new token, once. */
import { checkBody, scimUpstream } from "@/lib/scim-bff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = () => scimUpstream({ path: "/api/scim/tokens" });

export async function POST(req: Request): Promise<Response> {
  const body = await req.text();
  const res = await scimUpstream({
    method: "POST",
    path: "/api/scim/tokens",
    body,
    contentType: "application/json",
    precheck: checkBody(body),
    validate: (b) => (typeof (b as { token?: unknown } | null)?.token === "string" && (b as { token: string }).token ? null : "no token"),
  });
  res.headers.set("Cache-Control", "no-store");
  return res;
}
