/** POST /api/custom-roles/{id}/retire: refused while someone holds the role. */
import { checkIds } from "@/lib/access-reviews-bff";
import { customRoleUpstream } from "@/lib/custom-roles-bff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  return customRoleUpstream({ method: "POST", path: `/api/custom-roles/${id}/retire`, precheck: checkIds(id) });
}
