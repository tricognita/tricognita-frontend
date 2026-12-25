/** PUT {"name","capabilities"} edits a custom role. The change applies to its holders' next request. */
import { checkIds } from "@/lib/access-reviews-bff";
import { customRoleUpstream } from "@/lib/custom-roles-bff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const body = await req.text();
  return customRoleUpstream({ method: "PUT", path: `/api/custom-roles/${id}`, body, contentType: "application/json", precheck: checkIds(id) });
}
