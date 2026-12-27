/** GET lists the organisation's custom roles and who holds them; POST {"name","base_role","capabilities"} creates one. */
import { customRoleUpstream } from "@/lib/custom-roles-bff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = () => customRoleUpstream({ path: "/api/custom-roles" });

export async function POST(req: Request): Promise<Response> {
  return customRoleUpstream({ method: "POST", path: "/api/custom-roles", body: await req.text(), contentType: "application/json" });
}
