/** DELETE /api/scim/tokens/{id}: revoke a provisioning token. */
import { checkId, scimUpstream } from "@/lib/scim-bff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  return scimUpstream({ method: "DELETE", path: `/api/scim/tokens/${id}`, precheck: checkId(id) });
}
