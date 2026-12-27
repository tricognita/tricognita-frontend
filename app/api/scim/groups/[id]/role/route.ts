/** PUT /api/scim/groups/{id}/role: map a provisioned group to a role, or to none. Go checks the role value. */
import { checkBody, checkId, scimUpstream } from "@/lib/scim-bff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const body = await req.text();
  return scimUpstream({
    method: "PUT",
    path: `/api/scim/groups/${id}/role`,
    body,
    contentType: "application/json",
    precheck: () => checkId(id)() ?? checkBody(body)(),
  });
}
